import { Router } from "express";
import { AI_FEATURE_DISABLED_BETA, anthropicClient, skinAiGenerationAllowed } from "../lib/ai-gate";
import { SKIN_SYSTEM_PROMPT, skinCopyIsRestricted } from "../lib/skin-prompt";

const router = Router();

router.post("/generate", async (req, res) => {
  if (!skinAiGenerationAllowed()) {
    res.status(503).json({
      code: AI_FEATURE_DISABLED_BETA,
      error: "Skin generation is not available in the beta",
    });
    return;
  }

  try {
    const { prompt } = req.body as { prompt?: string };
    if (!prompt || typeof prompt !== "string") {
      res.status(400).json({ error: "prompt is required" });
      return;
    }

    const anthropic = anthropicClient();
    const message = await anthropic.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 8192,
      messages: [
        {
          role: "user",
          content: `Design a messaging app skin for this theme: "${prompt}"`,
        },
      ],
      system: SKIN_SYSTEM_PROMPT,
    });

    const block = message.content[0];
    if (block?.type !== "text" || !block.text) {
      res.status(500).json({ error: "Unexpected AI response" });
      return;
    }

    let skinData: Record<string, unknown>;
    try {
      const cleaned = block.text.trim().replace(/^```json\s*/i, "").replace(/```\s*$/i, "");
      skinData = JSON.parse(cleaned);
    } catch {
      res.status(500).json({ error: "Failed to parse skin data", raw: block.text });
      return;
    }

    if (skinCopyIsRestricted(skinData)) {
      res.status(422).json({
        code: "SKIN_THEME_RESTRICTED",
        error: "That theme uses a real person, team, or trademark. Ask for a generic style or a color palette instead.",
      });
      return;
    }

    res.json({
      skin: {
        id: `ai-${Date.now()}`,
        creator: "ai",
        price: 0,
        ...skinData,
      },
    });
  } catch (err) {
    console.error("Skin generation error:", err);
    res.status(500).json({ error: "Skin generation failed" });
  }
});

export default router;
