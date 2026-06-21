import type { Locator, Page } from "@playwright/test";

export type EducoderSpeed = "fast" | "normal" | "slow";

export type EducoderConfig = {
  account: string;
  password: string;
  chapterIndex: number;
  sectionIndex: number;
  alwaysStartFromFirstGroup: boolean;
  headless: boolean;
  speed: EducoderSpeed;
};

export type QuestionBank = {
  chapters: QuestionChapter[];
};

export type QuestionChapter = {
  title: string;
  sections: QuestionSection[];
};

export type QuestionSection = {
  title: string;
  questionGroups: QuestionGroup[];
  questions: Question[];
};

export type QuestionGroup = {
  questions: Question[];
};

export type Question = {
  type: string;
  prompt: string;
  answer: string[];
  options: QuestionOption[];
};

export type QuestionOption = {
  key: string;
  text: string;
};

export type EducoderTarget = {
  chapter: QuestionChapter;
  section: QuestionSection;
};

type PaceRange = readonly [number, number];
type PaceProfile = Record<
  | "action"
  | "shortAction"
  | "navigation"
  | "retry"
  | "betweenGroups"
  | "beforeEvaluation"
  | "afterEvaluation"
  | "betweenSections",
  PaceRange
>;

const COURSE_TITLE = "软件工程与项目管理（23计算机）";
const COURSE_TEACHER = "王求真";

// 平台对连续高速操作比较敏感；所有关键动作都经过随机节奏控制。
const PACE_BY_SPEED: Record<EducoderSpeed, PaceProfile> = {
  fast: {
    action: [250, 800],
    shortAction: [120, 400],
    navigation: [700, 1_800],
    retry: [500, 1_000],
    betweenGroups: [1_000, 2_500],
    beforeEvaluation: [1_500, 3_500],
    afterEvaluation: [1_500, 3_500],
    betweenSections: [2_500, 6_000],
  },
  normal: {
    action: [500, 1_600],
    shortAction: [250, 900],
    navigation: [1_200, 3_200],
    retry: [900, 1_800],
    betweenGroups: [2_000, 5_000],
    beforeEvaluation: [2_500, 7_000],
    afterEvaluation: [2_500, 6_500],
    betweenSections: [5_000, 12_000],
  },
  slow: {
    action: [900, 2_600],
    shortAction: [500, 1_500],
    navigation: [2_000, 5_000],
    retry: [1_500, 3_000],
    betweenGroups: [4_000, 9_000],
    beforeEvaluation: [5_000, 12_000],
    afterEvaluation: [5_000, 11_000],
    betweenSections: [10_000, 22_000],
  },
};

const QUESTION_READ_MULTIPLIER: Record<EducoderSpeed, number> = {
  fast: 0.65,
  normal: 1,
  slow: 1.7,
};

let PACE = PACE_BY_SPEED.normal;
let activeSpeed: EducoderSpeed = "normal";

/** 读取扁平 YAML 配置；缺失账号密码时保留空值，由入口统一报错。 */
export async function readEducoderConfig(
  configPath: string = Deno.env.get("EDUCODER_CONFIG") ??
    "educoder.config.yaml",
): Promise<EducoderConfig> {
  const values = await readYamlConfig(configPath);
  return {
    account: readString(values, "account", ""),
    password: readString(values, "password", ""),
    chapterIndex: readPositiveInteger(values, "chapterIndex", 1),
    sectionIndex: readPositiveInteger(values, "sectionIndex", 1),
    alwaysStartFromFirstGroup: readBoolean(
      values,
      "alwaysStartFromFirstGroup",
      false,
    ),
    headless: readBoolean(values, "headless", true),
    speed: readSpeed(values, "speed", "normal"),
  };
}

/** 保留单小节加载接口，方便 Playwright Test 或临时调试复用。 */
export async function loadEducoderTarget(
  config: Pick<EducoderConfig, "chapterIndex" | "sectionIndex">,
  questionsPath = "data/questions.json",
): Promise<EducoderTarget> {
  const targets = await loadEducoderTargets(config, questionsPath);
  const target = targets[0];

  if (!target) {
    throw new Error("No Educoder target sections found.");
  }

  return target;
}

/** 从配置起点展开目标列表：当前章节剩余小节 + 后续所有章节。 */
export async function loadEducoderTargets(
  config: Pick<EducoderConfig, "chapterIndex" | "sectionIndex">,
  questionsPath = "data/questions.json",
): Promise<EducoderTarget[]> {
  const questionBank = await loadQuestionBank(questionsPath);
  const startChapterIndex = config.chapterIndex - 1;
  const startSectionIndex = config.sectionIndex - 1;
  const startChapter = questionBank.chapters[startChapterIndex];

  if (!startChapter) {
    throw new Error(
      `No chapter found at chapterIndex=${config.chapterIndex}`,
    );
  }

  const startSection = startChapter.sections[startSectionIndex];
  if (!startSection) {
    throw new Error(
      `No section found at sectionIndex=${config.sectionIndex} in ${startChapter.title}`,
    );
  }

  const targets: EducoderTarget[] = [];
  for (
    let chapterIndex = startChapterIndex;
    chapterIndex < questionBank.chapters.length;
    chapterIndex++
  ) {
    const chapter = questionBank.chapters[chapterIndex];
    if (!chapter) {
      continue;
    }

    const firstSectionIndex = chapterIndex === startChapterIndex
      ? startSectionIndex
      : 0;

    for (
      let sectionIndex = firstSectionIndex;
      sectionIndex < chapter.sections.length;
      sectionIndex++
    ) {
      const section = chapter.sections[sectionIndex];
      if (section) {
        targets.push({ chapter, section });
      }
    }
  }

  return targets;
}

async function loadQuestionBank(questionsPath: string) {
  const questionBank = JSON.parse(
    await Deno.readTextFile(questionsPath),
  ) as QuestionBank;

  return questionBank;
}

export async function runEducoderClassroomExperiment(
  page: Page,
  config: EducoderConfig,
  target: EducoderTarget,
) {
  await runEducoderClassroomExperiments(page, config, [target]);
}

/** 登录一次并循环处理所有目标小节；每个小节完成后关闭题目页再回到课程页。 */
export async function runEducoderClassroomExperiments(
  page: Page,
  config: EducoderConfig,
  targets: EducoderTarget[],
) {
  if (targets.length === 0) {
    throw new Error("No Educoder target sections provided.");
  }

  activeSpeed = config.speed;
  PACE = PACE_BY_SPEED[activeSpeed];
  let coursePage = await openEducoderClassroomExperimentPage(page, config);

  for (const [targetIndex, target] of targets.entries()) {
    console.log(
      `Opening section ${
        targetIndex + 1
      }/${targets.length}: ${target.chapter.title} / ${target.section.title}`,
    );

    const openedSection = await openExperimentSectionWithRecovery(
      page,
      coursePage,
      target,
    );
    coursePage = openedSection.coursePage;

    await answerCurrentAndFollowingGroups(
      openedSection.questionPage,
      target,
      config,
    );
    await pace(openedSection.questionPage, PACE.betweenSections);
    await closeCompletedQuestionPage(openedSection.questionPage);
    await coursePage.bringToFront().catch(() => undefined);
    await coursePage.waitForLoadState("networkidle", { timeout: 10_000 })
      .catch(() => undefined);
    await pace(coursePage, PACE.navigation);
  }
}

async function openEducoderClassroomExperimentPage(
  page: Page,
  config: EducoderConfig,
) {
  const accountInput = page.getByRole("textbox", {
    name: "请输入有效的手机号/邮箱号/账号",
  });
  const passwordInput = page.getByRole("textbox", { name: "密码" });

  await page.goto("https://www.educoder.net/");
  await pacedClick(page, page.getByText("登录 / 注册"));
  await accountInput.click();
  await accountInput.fill(config.account);
  await pace(page, PACE.shortAction);
  await passwordInput.click();
  await passwordInput.fill(config.password);
  await pacedClick(page, page.getByRole("button", { name: "登录" }));
  await pacedClick(page, page.locator(".iconfont.icon-htmal5icon19"));
  await pacedClick(page, page.locator("aside > div").first());

  const coursePage = await openCourse(page);
  await pacedClick(
    coursePage,
    coursePage.locator("div").filter({ hasText: "课堂实验" }).nth(5),
    PACE.navigation,
  );
  return coursePage;
}

/** Playwright Test 使用这个值给长章节留出足够超时时间。 */
export function educoderTimeoutMs(
  _config: EducoderConfig,
  targetOrTargets?: EducoderTarget | EducoderTarget[],
): number {
  const targets = Array.isArray(targetOrTargets)
    ? targetOrTargets
    : targetOrTargets
    ? [targetOrTargets]
    : [];
  const groupCount = targets.reduce(
    (total, target) => total + target.section.questionGroups.length,
    0,
  );
  const sectionCount = Math.max(1, targets.length);

  return 120_000 + 30_000 * sectionCount + 45_000 * Math.max(1, groupCount);
}

async function answerCurrentAndFollowingGroups(
  page: Page,
  target: EducoderTarget,
  config: EducoderConfig,
) {
  // Educoder 会记住上次所在题组；配置为 true 时先回到第一题组再顺序作答。
  const startQuestionGroupIndex = config.alwaysStartFromFirstGroup
    ? await rewindToFirstQuestionGroup(page, target.section.questionGroups)
    : await currentQuestionGroupIndex(page, target.section.questionGroups);

  for (
    let groupIndex = startQuestionGroupIndex;
    groupIndex < target.section.questionGroups.length;
    groupIndex++
  ) {
    console.log(
      `Answering question group ${
        groupIndex + 1
      }/${target.section.questionGroups.length}: ${target.section.title}`,
    );

    const questionGroup = target.section.questionGroups[groupIndex];
    if (!questionGroup) {
      throw new Error(`No question group found at index ${groupIndex}`);
    }

    if (groupIndex > startQuestionGroupIndex) {
      const firstQuestion = questionGroup.questions[0];
      if (!firstQuestion) {
        throw new Error(`No first question found at group index ${groupIndex}`);
      }

      await waitForQuestion(page, firstQuestion);
    }

    await paceForQuestionGroup(page, questionGroup);
    await answerQuestionGroup(page, questionGroup);
    await clickRunEvaluation(page);

    if (groupIndex < target.section.questionGroups.length - 1) {
      console.log(`Opening next question group: ${target.section.title}`);
      await openNextQuestionGroup(page);
    }
  }
}

async function closeCompletedQuestionPage(page: Page) {
  if (page.isClosed()) {
    return;
  }

  await page.close();
}

async function openExperimentSectionWithRecovery(
  homePage: Page,
  coursePage: Page,
  target: EducoderTarget,
) {
  let activeCoursePage = coursePage;

  // 平台偶尔会关闭或替换课堂弹窗页；这里只对“页面关闭”做一次恢复重试。
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (activeCoursePage.isClosed()) {
      activeCoursePage = await reopenCourseExperimentPage(homePage);
    }

    try {
      return {
        coursePage: activeCoursePage,
        questionPage: await openExperimentSection(
          activeCoursePage,
          target.chapter,
          target.section,
        ),
      };
    } catch (error) {
      if (
        attempt === 1 &&
        isClosedPageError(error) &&
        !homePage.isClosed()
      ) {
        console.log("Course page was closed. Reopening it and retrying.");
        activeCoursePage = await reopenCourseExperimentPage(homePage);
        await pace(activeCoursePage, PACE.retry);
        continue;
      }

      throw error;
    }
  }

  throw new Error(`Failed to open section "${target.section.title}".`);
}

async function reopenCourseExperimentPage(
  homePage: Page,
) {
  if (homePage.isClosed()) {
    throw new Error(
      "Cannot reopen course page because the home page is closed.",
    );
  }

  const coursePage = await openCourse(homePage);
  await pacedClick(
    coursePage,
    coursePage.locator("div").filter({ hasText: "课堂实验" }).nth(5),
    PACE.navigation,
  );
  return coursePage;
}

async function openCourse(page: Page) {
  const courseCard = page.getByText(COURSE_TITLE, { exact: true })
    .first()
    .locator(
      `xpath=ancestor::*[.//*[normalize-space()='${COURSE_TEACHER}']][1]`,
    );
  await courseCard.waitFor({ state: "visible" });
  await courseCard.scrollIntoViewIfNeeded();

  const popupPromise = page.waitForEvent("popup");
  await pace(page, PACE.action);
  await courseCard.click();
  const coursePage = await popupPromise;
  await pace(coursePage, PACE.navigation);
  return coursePage;
}

async function openExperimentSection(
  page: Page,
  chapter: QuestionChapter,
  section: QuestionSection,
) {
  const timeoutAt = Date.now() + 45_000;
  let lastError: unknown;

  while (Date.now() < timeoutAt) {
    try {
      // 有时第一次点击章节后内容区没有切过去，所以每轮重试都重新点击章节。
      await openExperimentChapter(page, chapter);

      const sectionCard = sectionCardLocator(page, section);
      await sectionCard.waitFor({ state: "visible", timeout: 3_000 });

      const startButton = sectionCard.locator('aside[class*="flexBox"]')
        .filter({
          hasText: "开始学习",
        })
        .first();

      await pace(page, PACE.action);
      const [popup] = await Promise.all([
        page.waitForEvent("popup", { timeout: 15_000 }),
        startButton.click({ timeout: 5_000 }),
      ]);

      await pace(popup, PACE.navigation);
      return popup;
    } catch (error) {
      if (page.isClosed() || isClosedPageError(error)) {
        throw error;
      }

      lastError = error;
      await pace(page, PACE.retry);
    }
  }

  throw new Error(
    `Failed to open section "${section.title}": ${formatError(lastError)}`,
  );
}

async function openExperimentChapter(page: Page, chapter: QuestionChapter) {
  const chapterLink = page.getByRole("link", {
    name: chapter.title,
    exact: true,
  }).first();

  await chapterLink.scrollIntoViewIfNeeded({ timeout: 5_000 });
  await pace(page, PACE.action);
  await chapterLink.click({ timeout: 5_000 });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(
    () => undefined,
  );
  await pace(page, PACE.navigation);
}

function sectionCardLocator(page: Page, section: QuestionSection) {
  // 必须精确匹配小节名，避免“需求工程”匹配到“需求工程的输出和评审”。
  return page.locator('div[class*="listItem"]').filter({
    has: page.locator('span[class*="name"]').filter({
      hasText: exactTextPattern(section.title),
    }),
  }).first();
}

async function answerQuestionGroup(
  page: Page,
  questionGroup: QuestionGroup,
) {
  const firstQuestion = questionGroup.questions[0];
  if (!firstQuestion) {
    throw new Error("Question group has no questions.");
  }

  await waitForQuestion(page, firstQuestion);

  for (const question of questionGroup.questions) {
    if (question.answer.length === 0) {
      throw new Error(
        `No answer options found for question: ${question.prompt}`,
      );
    }

    for (const option of question.options) {
      await setQuestionOptionSelected(
        page,
        question,
        option,
        question.answer.includes(option.key),
      );
    }
  }
}

async function findVisibleQuestionGroup(
  page: Page,
  questionGroups: QuestionGroup[],
) {
  const timeoutAt = Date.now() + 30_000;

  while (Date.now() < timeoutAt) {
    for (const questionGroup of questionGroups) {
      const firstQuestion = questionGroup.questions[0];
      if (firstQuestion && await isQuestionVisible(page, firstQuestion)) {
        return questionGroup;
      }
    }

    await page.waitForTimeout(500);
  }

  throw new Error("No pending question group matches the current page.");
}

async function currentQuestionGroupIndex(
  page: Page,
  questionGroups: QuestionGroup[],
) {
  const questionGroup = await findVisibleQuestionGroup(page, questionGroups);
  return questionGroups.indexOf(questionGroup);
}

async function rewindToFirstQuestionGroup(
  page: Page,
  questionGroups: QuestionGroup[],
) {
  let currentIndex = await currentQuestionGroupIndex(page, questionGroups);

  // 题组顺序来自题库数据；页面上只有上一关/下一关，不能直接跳任意题组。
  while (currentIndex > 0) {
    await openPreviousQuestionGroup(page);
    const previousGroup = questionGroups[currentIndex - 1];
    const firstQuestion = previousGroup?.questions[0];
    if (!firstQuestion) {
      throw new Error(
        `No first question found at group index ${currentIndex - 1}`,
      );
    }

    await waitForQuestion(page, firstQuestion);
    currentIndex--;
  }

  return currentIndex;
}

async function waitForQuestion(page: Page, question: Question) {
  try {
    await questionContainer(page, question).waitFor({
      state: "visible",
      timeout: 30_000,
    });
  } catch (error) {
    throw new Error(
      `Question did not appear: ${question.prompt}. ${formatError(error)}`,
    );
  }
}

async function isQuestionVisible(page: Page, question: Question) {
  return await isVisible(questionContainer(page, question), 1_000);
}

async function setQuestionOptionSelected(
  page: Page,
  question: Question,
  option: QuestionOption,
  selected: boolean,
) {
  const optionLocator = questionOptionLocator(page, question, option);
  const input = optionLocator.locator("input").first();
  const inputType = await input.getAttribute("type");

  if (await isChecked(input) === selected) {
    return;
  }

  if (!selected && inputType === "radio") {
    return;
  }

  await pace(page, PACE.shortAction);
  await setInputChecked(input, optionLocator, selected);
  await waitForCheckedState(page, input, selected);
  await pace(page, PACE.shortAction);
}

async function setInputChecked(
  input: Locator,
  fallbackClickTarget: Locator,
  selected: boolean,
) {
  try {
    // Ant Design 的 label/外层 a 在滚动容器里偶尔会吞点击；直接操作 input 更稳。
    if (selected) {
      await input.check({ force: true, timeout: 5_000 });
    } else {
      await input.uncheck({ force: true, timeout: 5_000 });
    }
    return;
  } catch {
    await fallbackClickTarget.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(
      () => undefined,
    );
    await fallbackClickTarget.click({ force: true, timeout: 5_000 });
  }
}

function questionOptionLocator(
  page: Page,
  question: Question,
  option: QuestionOption,
) {
  // 选项文字可能重复，点击时只按 A/B/C/D 这类选项标号定位。
  return questionContainer(page, question)
    .locator(".option a.flex-container")
    .filter({
      has: page.locator("span.checkTitle", { hasText: `${option.key}、` }),
    })
    .first();
}

function questionContainer(page: Page, question: Question) {
  // 所有选项定位都先收敛到题目 li，避免跨题误点同名选项。
  return page.locator("ul.choose-container > li").filter({
    has: page.locator(".subject .subject-body", {
      hasText: normalizeQuestionText(question.prompt),
    }),
  }).first();
}

function normalizeQuestionText(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

function exactTextPattern(text: string) {
  return new RegExp(`^\\s*${escapeRegExp(text)}\\s*$`);
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function pacedClick(
  page: Page,
  locator: Locator,
  before: PaceRange = PACE.action,
  after: PaceRange = PACE.shortAction,
) {
  await pace(page, before);
  await locator.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(
    () => undefined,
  );
  await locator.click({ timeout: 10_000 });
  await pace(page, after);
}

async function paceForQuestionGroup(page: Page, questionGroup: QuestionGroup) {
  const textLength = questionGroup.questions.reduce((total, question) => {
    const optionLength = question.options.reduce(
      (sum, option) => sum + option.text.length,
      0,
    );
    return total + question.prompt.length + optionLength;
  }, 0);
  const estimatedReadingMs = 1_800 + questionGroup.questions.length * 700 +
    textLength * 14;
  const multipliedReadingMs = estimatedReadingMs *
    QUESTION_READ_MULTIPLIER[activeSpeed];
  const boundedReadingMs = clamp(multipliedReadingMs, 2_000, 20_000);

  // 等待时间随题目文字量增长，再叠加随机抖动，避免固定节奏。
  await page.waitForTimeout(
    Math.round(boundedReadingMs + randomBetween(0, 2_500)),
  );
}

async function pace(page: Page, range: PaceRange) {
  await page.waitForTimeout(randomBetween(range[0], range[1]));
}

function randomBetween(min: number, max: number) {
  return Math.round(min + Math.random() * (max - min));
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

async function isVisible(locator: Locator, timeout: number) {
  try {
    await locator.waitFor({ state: "visible", timeout });
    return true;
  } catch {
    return false;
  }
}

async function isChecked(locator: Locator) {
  try {
    return await locator.isChecked();
  } catch {
    return false;
  }
}

async function waitForCheckedState(
  page: Page,
  locator: Locator,
  checked: boolean,
) {
  const timeoutAt = Date.now() + 5_000;

  while (Date.now() < timeoutAt) {
    if (await isChecked(locator) === checked) {
      return;
    }

    await page.waitForTimeout(100);
  }

  throw new Error(
    `Option did not become ${checked ? "checked" : "unchecked"}.`,
  );
}

async function clickRunEvaluation(page: Page) {
  const runButton = page.locator(
    'div[class*="eval-btn-group"] button[class*="btn-run"], button[title="运行评测"]',
  ).filter({ hasText: "评测" }).first();

  await pace(page, PACE.beforeEvaluation);
  await runButton.scrollIntoViewIfNeeded();
  await runButton.click();
  await waitForEvaluationSettled(page, runButton);
  await pace(page, PACE.afterEvaluation);
}

async function waitForEvaluationSettled(page: Page, runButton: Locator) {
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(
    () => undefined,
  );

  const timeoutAt = Date.now() + 30_000;
  while (Date.now() < timeoutAt) {
    if (await runButton.isEnabled().catch(() => false)) {
      return;
    }

    await page.waitForTimeout(200);
  }

  throw new Error("Evaluation did not settle before timeout.");
}

async function openNextQuestionGroup(page: Page) {
  const nextTask = page.getByRole("link", { name: "下一关" }).first();

  await pace(page, PACE.betweenGroups);
  await nextTask.scrollIntoViewIfNeeded({ timeout: 5_000 });
  await nextTask.click({ timeout: 5_000 });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(
    () => undefined,
  );
  await pace(page, PACE.navigation);
}

async function openPreviousQuestionGroup(page: Page) {
  const previousTask = page.getByRole("link", { name: "上一关" }).first();

  await pace(page, PACE.action);
  await previousTask.scrollIntoViewIfNeeded({ timeout: 5_000 });
  await previousTask.click({ timeout: 5_000 });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(
    () => undefined,
  );
  await pace(page, PACE.navigation);
}

async function readYamlConfig(configPath: string) {
  try {
    return parseFlatYaml(await Deno.readTextFile(configPath));
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return new Map<string, string | number | boolean>();
    }

    throw error;
  }
}

function parseFlatYaml(source: string) {
  const values = new Map<string, string | number | boolean>();

  // 配置只需要扁平 key/value；避免为了几个字段引入完整 YAML 依赖。
  source.split(/\r?\n/).forEach((line, index) => {
    const strippedLine = stripYamlComment(line).trim();
    if (!strippedLine) {
      return;
    }

    const match = strippedLine.match(/^([A-Za-z][A-Za-z0-9_]*):(?:\s*(.*))?$/);
    if (!match) {
      throw new Error(`Invalid config line ${index + 1}: ${line}`);
    }

    values.set(match[1], parseYamlScalar(match[2] ?? ""));
  });

  return values;
}

function stripYamlComment(line: string) {
  let quote: string | undefined;

  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if ((char === '"' || char === "'") && line[index - 1] !== "\\") {
      quote = quote === char ? undefined : quote ?? char;
    }

    if (char === "#" && !quote) {
      return line.slice(0, index);
    }
  }

  return line;
}

function parseYamlScalar(rawValue: string) {
  const value = rawValue.trim();
  if (!value) {
    return "";
  }

  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  if (/^-?\d+$/.test(value)) {
    return Number(value);
  }

  return value;
}

function readString(
  values: Map<string, string | number | boolean>,
  name: string,
  fallback: string,
) {
  const value = values.get(name);
  if (value === undefined) {
    return fallback;
  }

  return String(value);
}

function readPositiveInteger(
  values: Map<string, string | number | boolean>,
  name: string,
  fallback: number,
) {
  const value = readInteger(values, name, fallback);
  if (value < 1) {
    throw new Error(`${name} must be a positive integer, got: ${value}`);
  }

  return value;
}

function readInteger(
  values: Map<string, string | number | boolean>,
  name: string,
  fallback: number,
) {
  const value = values.get(name) ?? fallback;
  const numberValue = Number(value);

  if (!Number.isInteger(numberValue)) {
    throw new Error(`${name} must be an integer, got: ${value}`);
  }

  return numberValue;
}

function readBoolean(
  values: Map<string, string | number | boolean>,
  name: string,
  fallback: boolean,
) {
  const value = values.get(name);
  if (value === undefined) {
    return fallback;
  }

  if (typeof value === "boolean") {
    return value;
  }

  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  throw new Error(`${name} must be true or false, got: ${value}`);
}

function readSpeed(
  values: Map<string, string | number | boolean>,
  name: string,
  fallback: EducoderSpeed,
) {
  const value = values.get(name);
  if (value === undefined) {
    return fallback;
  }

  if (value === "fast" || value === "normal" || value === "slow") {
    return value;
  }

  throw new Error(`${name} must be fast, normal, or slow, got: ${value}`);
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isClosedPageError(error: unknown) {
  return /Target page, context or browser has been closed|Page closed|has been closed/
    .test(formatError(error));
}
