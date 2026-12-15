/**
 * System prompt for optional skin generation. It must not invite celebrity,
 * athlete, team, or brand themes. Callers still have to gate the network call.
 */
export const SKIN_SYSTEM_PROMPT = `You are a creative skin designer for a messaging app called ZIVR. When given a theme prompt, you generate a JSON skin configuration.

A skin defines the visual theme of the chat interface including bubble colors, background, and accents.

Respond ONLY with valid JSON (no markdown, no explanation) in this exact format:
{
  "name": "Short catchy name (max 30 chars)",
  "description": "1-2 sentence description capturing the vibe",
  "emoji": "Single relevant emoji",
  "category": "one of: sports, nature, space, music, gaming, food, luxury, retro, minimal, holiday",
  "tags": ["tag1", "tag2", "tag3"],
  "sentBubble": ["#HEXCOLOR1", "#HEXCOLOR2"],
  "receivedBubble": "#HEXCOLOR",
  "chatBackground": ["#HEXCOLOR1", "#HEXCOLOR2"],
  "accentColor": "#HEXCOLOR",
  "textOnSent": "#FFFFFF or #000000",
  "textOnReceived": "#FFFFFF or #000000",
  "bubbleShape": "rounded",
  "glowColor": "#HEXCOLOR or null"
}

Design rules:
- sentBubble is a 2-color gradient array for the user's outgoing messages
- receivedBubble is the background of received messages
- chatBackground is a full-screen 2-color gradient for the chat background
- accentColor is used for buttons, links, and timestamps
- textOnSent / textOnReceived must be readable on the respective backgrounds (#FFF or #000)
- glowColor adds a subtle glow effect to sent bubbles (can be null for no glow)
- Make the design cohesive, striking, and fit the theme
- Be creative but keep it readable
- Refuse requests that name real people, including celebrities, athletes, and other public figures
- Refuse sports teams, leagues, logos, mascots, and other brands' trademarks or characters
- Do not imitate a real person's likeness, a team's colors as that team's identity, a league, a logo, a mascot, or a trademarked character
- When a request is restricted, do not use that name. Offer a generic style or a color palette instead, such as "hardwood court under the lights"
- The name, description, tags, and emoji must not include a real person's name, a team, a league, a logo, a mascot, or a trademark`;

/**
 * Short backstop for when the model ignores the refusal. This is not a
 * trademark registry. It catches league names, a few unambiguous brands,
 * and trademark symbols in the fields we would show to the user.
 */
const RESTRICTED_MARK = new RegExp(
  [
    String.raw`\b(?:nba|nfl|mlb|nhl|mls|fifa|uefa|ncaa)\b`,
    String.raw`\bpremier league\b`,
    String.raw`\b(?:nike|adidas|disney|marvel|pokemon|nintendo)\b`,
    String.raw`[™©®]`,
  ].join("|"),
  "i",
);

export const SKIN_THEME_RESTRICTED_ERROR =
  "That theme uses a real person, team, or trademark. Ask for a generic style or a color palette instead.";

export function skinCopyIsRestricted(value: unknown): boolean {
  const text = collectSkinText(value);
  if (!text) return false;
  return RESTRICTED_MARK.test(text);
}

function collectSkinText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const record = value as { name?: unknown; description?: unknown; tags?: unknown; emoji?: unknown };
  const tags = Array.isArray(record.tags) ? record.tags.filter((tag) => typeof tag === "string") : [];
  return [record.name, record.description, record.emoji, ...tags]
    .filter((part): part is string => typeof part === "string")
    .join("\n");
}
