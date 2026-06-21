type AnswerKey = string;

type SourceQuestion = {
  sourceLine: number;
  sourceOrder: number;
  number: number;
  type: string;
  answer: AnswerKey[];
  promptLines: string[];
  options: QuestionOption[];
};

type QuestionOption = {
  key: string;
  text: string;
  correct: boolean;
};

type Question = {
  id: string;
  sourceLine: number;
  sourceOrder: number;
  orderInSection: number;
  sourceGroupIndex: number;
  groupOrder: number;
  number: number;
  type: string;
  answer: AnswerKey[];
  prompt: string;
  options: QuestionOption[];
};

type QuestionGroup = {
  sourceGroupIndex: number;
  order: number;
  sourceLineStart: number;
  sourceLineEnd: number;
  questionNumbers: number[];
  questions: Question[];
};

type Section = {
  index: number;
  title: string;
  sourceLine: number;
  questionGroups: QuestionGroup[];
  questions: Question[];
};

type SourceSection = {
  index: number;
  title: string;
  sourceLine: number;
  sourceQuestions: SourceQuestion[];
};

type Chapter = {
  index: number;
  title: string;
  sourceLine: number;
  sections: Section[];
};

type SourceChapter = {
  index: number;
  title: string;
  sourceLine: number;
  sections: SourceSection[];
};

type QuestionBank = {
  source: string;
  title: string;
  stats: {
    chapters: number;
    sections: number;
    questionGroups: number;
    sectionsWithMultipleGroups: number;
    questions: number;
  };
  chapters: Chapter[];
  questions: Array<
    Question & {
      chapterIndex: number;
      chapterTitle: string;
      sectionIndex: number;
      sectionTitle: string;
    }
  >;
};

const sourcePath = Deno.args[0] ?? "questions_all.md";
const outputPath = Deno.args[1] ?? "data/questions.json";

const titlePattern = /^#\s+(.+)$/;
const chapterPattern = /^##\s+(.+)$/;
const sectionPattern = /^###\s+(.+)$/;
const questionPattern = /^\*\*第(\d+)题\s+\[([^\]]+)\]\*\*\s+答案:\s*(.+?)\s*$/;
const promptPattern = /^>\s?(.*)$/;
const optionPattern = /^-\s*([A-Z])\.\s*(.*)$/;

const markdown = await Deno.readTextFile(sourcePath);
const lines = markdown.split(/\r?\n/);

let title = "";
const sourceChapters: SourceChapter[] = [];
let currentChapter: SourceChapter | undefined;
let currentSection: SourceSection | undefined;
let currentQuestion: SourceQuestion | undefined;
let sourceQuestionCount = 0;

for (const [lineIndex, rawLine] of lines.entries()) {
  const lineNumber = lineIndex + 1;
  const line = rawLine.trimEnd();

  const titleMatch = line.match(titlePattern);
  if (titleMatch && !line.startsWith("##")) {
    title = titleMatch[1].trim();
    continue;
  }

  const chapterMatch = line.match(chapterPattern);
  if (chapterMatch && !line.startsWith("###")) {
    currentChapter = {
      index: sourceChapters.length + 1,
      title: chapterMatch[1].trim(),
      sourceLine: lineNumber,
      sections: [],
    };
    sourceChapters.push(currentChapter);
    currentSection = undefined;
    currentQuestion = undefined;
    continue;
  }

  const sectionMatch = line.match(sectionPattern);
  if (sectionMatch) {
    if (!currentChapter) {
      throw new Error(`Section before chapter at line ${lineNumber}`);
    }

    currentSection = {
      index: currentChapter.sections.length + 1,
      title: sectionMatch[1].trim(),
      sourceLine: lineNumber,
      sourceQuestions: [],
    };
    currentChapter.sections.push(currentSection);
    currentQuestion = undefined;
    continue;
  }

  const questionMatch = line.match(questionPattern);
  if (questionMatch) {
    if (!currentSection) {
      throw new Error(`Question before section at line ${lineNumber}`);
    }

    currentQuestion = {
      sourceLine: lineNumber,
      sourceOrder: ++sourceQuestionCount,
      number: Number(questionMatch[1]),
      type: questionMatch[2].trim(),
      answer: parseAnswer(questionMatch[3]),
      promptLines: [],
      options: [],
    };
    currentSection.sourceQuestions.push(currentQuestion);
    continue;
  }

  if (!currentQuestion) {
    continue;
  }

  const promptMatch = line.match(promptPattern);
  if (promptMatch) {
    currentQuestion.promptLines.push(promptMatch[1].trim());
    continue;
  }

  const optionMatch = line.match(optionPattern);
  if (optionMatch) {
    const key = optionMatch[1];
    const rawText = optionMatch[2].trim();
    const correct = rawText.includes("✅") ||
      currentQuestion.answer.includes(key);

    currentQuestion.options.push({
      key,
      text: rawText.replaceAll("✅", "").trim(),
      correct,
    });
  }
}

const chapters = sourceChapters.map((chapter) => ({
  index: chapter.index,
  title: chapter.title,
  sourceLine: chapter.sourceLine,
  sections: chapter.sections.map((section) =>
    finalizeSection(chapter, section)
  ),
}));

const flatQuestions = chapters.flatMap((chapter) =>
  chapter.sections.flatMap((section) =>
    section.questions.map((question) => ({
      chapterIndex: chapter.index,
      chapterTitle: chapter.title,
      sectionIndex: section.index,
      sectionTitle: section.title,
      ...question,
    }))
  )
);

const sections = chapters.flatMap((chapter) => chapter.sections);
const questionBank: QuestionBank = {
  source: sourcePath,
  title,
  stats: {
    chapters: chapters.length,
    sections: sections.length,
    questionGroups: sections.reduce(
      (total, section) => total + section.questionGroups.length,
      0,
    ),
    sectionsWithMultipleGroups:
      sections.filter((section) => section.questionGroups.length > 1).length,
    questions: flatQuestions.length,
  },
  chapters,
  questions: flatQuestions,
};

await Deno.writeTextFile(
  outputPath,
  `${JSON.stringify(questionBank, null, 2)}\n`,
);

function parseAnswer(answerText: string): AnswerKey[] {
  return answerText
    .split(/[,，]/)
    .map((answer) => answer.trim())
    .filter(Boolean);
}

function finalizeSection(
  chapter: SourceChapter,
  section: SourceSection,
): Section {
  const sourceGroups = groupSourceQuestions(section.sourceQuestions);
  const orderedGroups = sourceGroups.toReversed();

  let orderInSection = 0;
  const questionGroups = orderedGroups.map((group, groupIndex) => {
    const questions = group.questions.map((question) => ({
      id: buildQuestionId(chapter.index, section.index, group.index, question),
      sourceLine: question.sourceLine,
      sourceOrder: question.sourceOrder,
      orderInSection: ++orderInSection,
      sourceGroupIndex: group.index,
      groupOrder: groupIndex + 1,
      number: question.number,
      type: question.type,
      answer: question.answer,
      prompt: question.promptLines.join("\n"),
      options: question.options,
    }));

    return {
      sourceGroupIndex: group.index,
      order: groupIndex + 1,
      sourceLineStart: group.questions[0]?.sourceLine ?? section.sourceLine,
      sourceLineEnd: group.questions.at(-1)?.sourceLine ?? section.sourceLine,
      questionNumbers: group.questions.map((question) => question.number),
      questions,
    };
  });

  return {
    index: section.index,
    title: section.title,
    sourceLine: section.sourceLine,
    questionGroups,
    questions: questionGroups.flatMap((group) => group.questions),
  };
}

function groupSourceQuestions(questions: SourceQuestion[]) {
  const groups: Array<{ index: number; questions: SourceQuestion[] }> = [];

  for (const question of questions) {
    const currentGroup = groups.at(-1);
    const previousQuestion = currentGroup?.questions.at(-1);
    const startsNewGroup = !currentGroup ||
      (previousQuestion !== undefined &&
        question.number <= previousQuestion.number);

    if (startsNewGroup) {
      groups.push({ index: groups.length + 1, questions: [] });
    }

    groups.at(-1)?.questions.push(question);
  }

  return groups;
}

function buildQuestionId(
  chapterIndex: number,
  sectionIndex: number,
  sourceGroupIndex: number,
  question: SourceQuestion,
): string {
  const chapter = String(chapterIndex).padStart(2, "0");
  const section = String(sectionIndex).padStart(2, "0");
  const group = String(sourceGroupIndex).padStart(2, "0");
  const number = String(question.number).padStart(2, "0");

  return `ch${chapter}-s${section}-g${group}-q${number}`;
}
