import { firefox } from "@playwright/test";
import {
  loadEducoderTargets,
  readEducoderConfig,
  runEducoderClassroomExperiments,
} from "./educoder.ts";

const config = await readEducoderConfig();

// 真实账号密码不放进仓库，运行前由本地 YAML 或 EDUCODER_CONFIG 指定。
if (!config.account || !config.password) {
  throw new Error(
    "Set account and password in educoder.config.yaml before running.",
  );
}

// chapterIndex/sectionIndex 是起点；这里会展开成从起点到最后章节的所有小节。
const targets = await loadEducoderTargets(config);
console.log(
  `Loaded ${targets.length} section(s) from chapterIndex=${config.chapterIndex}, sectionIndex=${config.sectionIndex}, speed=${config.speed}.`,
);

const browser = await firefox.launch({
  headless: config.headless,
});
let shouldCloseBrowser = true;

try {
  const page = await browser.newPage();
  await runEducoderClassroomExperiments(page, config, targets);
} catch (error) {
  console.error(error);

  // 有界面模式下保留浏览器，方便观察平台当前停在哪个页面。
  if (!config.headless) {
    shouldCloseBrowser = false;
    console.error("Automation failed. Browser is left open for inspection.");
    await new Promise(() => {});
  }

  throw error;
} finally {
  if (shouldCloseBrowser) {
    await browser.close();
  }
}
