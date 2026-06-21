import { test } from "@playwright/test";
import {
  educoderTimeoutMs,
  loadEducoderTarget,
  readEducoderConfig,
  runEducoderClassroomExperiment,
} from "../src/educoder.ts";

test.setTimeout(120_000);

test("educoder classroom experiment", async ({ page }) => {
  const educoderConfig = await readEducoderConfig();
  test.skip(
    !educoderConfig.account || !educoderConfig.password,
    "Set account and password in educoder.config.yaml to run this test.",
  );

  const target = await loadEducoderTarget(educoderConfig);
  test.setTimeout(educoderTimeoutMs(educoderConfig, target));

  await runEducoderClassroomExperiment(page, educoderConfig, target);
});
