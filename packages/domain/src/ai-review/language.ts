/**
 * Output language check for AI findings.
 *
 * Models occasionally ignore the Vietnamese instruction and answer in English.
 * The heuristic is intentionally permissive: findings quote code identifiers,
 * so only the prose is expected to carry Vietnamese markers.
 */

const VIETNAMESE_CHARS =
  /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;

const VIETNAMESE_WORDS =
  /\b(và|hoặc|không|cần|nên|phải|khi|nếu|được|này|theo|trong|với|của|lỗi|sửa|kiểm tra|quy tắc|nghiệp vụ)\b/i;

export function isLikelyVietnamese(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return VIETNAMESE_CHARS.test(trimmed) || VIETNAMESE_WORDS.test(trimmed);
}

/**
 * True when the batch reads as Vietnamese. Empty batches pass so an
 * empty-findings run is never flagged.
 */
export function findingsLookVietnamese(
  findings: readonly { explanation: string; suggestion: string }[],
): boolean {
  if (findings.length === 0) {
    return true;
  }
  const localized = findings.filter(
    (finding) =>
      isLikelyVietnamese(finding.explanation) ||
      isLikelyVietnamese(finding.suggestion),
  );
  return localized.length * 2 >= findings.length;
}

export const VIETNAMESE_RETRY_INSTRUCTION = [
  "",
  "BẮT BUỘC: Câu trả lời trước đã viết bằng tiếng Anh và bị từ chối.",
  "Hãy trả lời lại với evidence, explanation, suggestion, grounding_summary viết hoàn toàn bằng TIẾNG VIỆT.",
  "Giữ nguyên JSON schema, tên file và định danh code.",
].join("\n");
