/** Vietnamese labels for backend enums and redirect error codes. */

export const ROLE_LABELS: Record<string, string> = {
  admin: "Quản trị viên",
  tech_lead: "Tech Lead",
  developer: "Developer",
};

export const USER_STATUS_LABELS: Record<string, string> = {
  active: "Đang hoạt động",
  deactivated: "Đã vô hiệu hóa",
};

export const CONNECTION_STATUS_LABELS: Record<string, string> = {
  active: "Đã kết nối",
  invalid: "Thông tin xác thực không hợp lệ",
};

export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

export function userStatusLabel(status: string): string {
  return USER_STATUS_LABELS[status] ?? status;
}

export function connectionStatusLabel(status: string): string {
  return CONNECTION_STATUS_LABELS[status] ?? status;
}

const AI_FINDING_STATE_LABELS: Record<string, string> = {
  open: "Mở",
  accepted: "Đã chấp nhận",
  dismissed: "Đã bỏ qua",
  false_positive: "False positive",
};

export function aiFindingStateLabel(state: string): string {
  return AI_FINDING_STATE_LABELS[state] ?? state;
}

const AI_WARNING_LABELS: Record<string, string> = {
  diff_truncated: "Diff quá lớn nên đã cắt bớt",
  invalid_findings_dropped: "Đã bỏ phát hiện sai định dạng",
  invalid_lines_dropped: "Đã bỏ phát hiện trỏ sai dòng",
  low_value_findings_dropped:
    "Đã bỏ nhận xét nhỏ, thiên về style hoặc ít ảnh hưởng",
  false_positive_dropped:
    "Đã bỏ nhận xét mâu thuẫn với code (ví dụ đã có ?. mà vẫn báo thiếu null check)",
  unverified_findings_dropped:
    "Đã bỏ nhận xét không qua được bước tự kiểm chứng lại với code",
  non_vietnamese_output: "Model vẫn trả lời tiếng Anh",
  grounding_dropped: "Model trích KB nhưng sai đường dẫn nên không tính bám KB",
  no_knowledge_retrieved: "Không lấy được tài liệu KB nào cho lần chạy này",
};

/**
 * Turns the comma-joined `warningSafe` string into Vietnamese wording.
 * Codes may carry a count suffix (`invalid_lines_dropped:3`).
 */
export function aiWarningLabel(warning: string): string {
  return warning
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const separator = part.lastIndexOf(":");
      const code = separator > 0 ? part.slice(0, separator) : part;
      const count = separator > 0 ? part.slice(separator + 1) : "";
      const label = AI_WARNING_LABELS[code] ?? code;
      return /^\d+$/.test(count) ? `${label} (${count})` : label;
    })
    .join(" · ");
}

/** Maps the `?error=` values the API routes redirect with. */
export function formErrorMessage(code: string | undefined): string | null {
  if (code === undefined || code === "") {
    return null;
  }
  if (code === "unknown_action") {
    return "Hành động không hợp lệ.";
  }
  if (code === "knowledge_id_invalid") {
    return "GitLab project id của KB phải là số.";
  }
  if (code === "knowledge_same_as_code") {
    return "Repo KB phải khác repo code. Để trống nếu muốn dùng docs của chính repo code.";
  }
  if (code === "project_not_found") {
    return "Không tìm thấy dự án trên Allowlist.";
  }
  return "Không thực hiện được yêu cầu. Vui lòng kiểm tra lại thông tin và thử lại.";
}

export function formatDateTime(value: Date | null): string {
  if (value === null) {
    return "—";
  }
  return new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(value);
}
