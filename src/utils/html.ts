const PREVIEW_LENGTH = 100;
// Bounds the work on the JS thread: the input length is not under the host app's control.
const MAX_INPUT_LENGTH = 5000;

// A quoted attribute value may contain "<" and ">".
const TAG = /<(?:"[^"]*"|'[^']*'|[^<>"'])+>|<[^<>]+>/g;
const UNCLOSED_TAG = /<[a-z/!](?:"[^"]*"|'[^']*'|[^<>"'])*(?:"[^"]*|'[^']*)?$/i;

export const abstractify = (html?: string): string => {
  if (!html) {
    return "📎 Attachment";
  }

  const decodedHtml = removeHtmlEntities(truncateHtml(html))
    .replace(/<\/[a-zA-Z0-9\s]+>/g, "$& ") // Add spaces after closing tags
    .replace(/<br[\s/]*>/g, "$& ") // Add spaces after <br/> tags
    .replace(TAG, "") // Remove HTML tags
    .replace(/\s+/g, " ") // Replace multiple spaces with single space
    .trim(); // Drop leading/trailing whitespace left by tag removal

  if (!decodedHtml) {
    return "🖼 Image";
  }

  return decodedHtml.length > PREVIEW_LENGTH ? `${decodedHtml.slice(0, PREVIEW_LENGTH)}...` : decodedHtml;
};

const truncateHtml = (html: string): string =>
  html.length > MAX_INPUT_LENGTH
    ? html.slice(0, MAX_INPUT_LENGTH).replace(UNCLOSED_TAG, "") // Drop the tag the cut left open
    : html;

const removeHtmlEntities = (html: string): string => {
  const entities: { [key: string]: string } = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
    "&#x2F;": "/",
    "&#x60;": "`",
    "&#x3D;": "=",
    "&nbsp;": " ",
  };

  return html.replace(/&[^;&]+;/g, (entity) => {
    return entities[entity] || entity;
  });
};
