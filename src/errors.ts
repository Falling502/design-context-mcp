export type ErrorCode =
  | "AUTH_REQUIRED"
  | "INVALID_URL"
  | "INVALID_PATH"
  | "PAGE_LOAD_FAILED"
  | "ASSET_NOT_ALLOWED"
  | "DOWNLOAD_TOO_LARGE"
  | "DOWNLOAD_FAILED"
  | "THUMBNAIL_UNAVAILABLE"
  | "BROWSER_UNAVAILABLE"
  | "SIDEBAR_UNAVAILABLE"
  | "PAGE_NOT_FOUND"
  | "ELEMENT_INVALID"
  | "ELEMENT_NOT_FOUND"
  | "ELEMENT_UNAVAILABLE"
  | "CLIPBOARD_FAILED"
  | "FLOW_INVALID"
  | "FLOW_CONFLICT"
  | "FLOW_WRITE_FAILED"
  | "PROVIDER_UNAVAILABLE"
  | "PROVIDER_MISMATCH"
  | "AI_NOT_CONFIGURED"
  | "AI_UNAVAILABLE"
  | "VISUAL_INVALID"
  | "VISUAL_LIMIT"
  | "VISUAL_CAPTURE_FAILED"
  | "CODE_RULES_INVALID";

export class McpError extends Error {
  readonly code: ErrorCode;
  readonly recovery: string;
  readonly details?: string;

  constructor(code: ErrorCode, message: string, recovery: string, details?: string) {
    super(message);
    this.name = "McpError";
    this.code = code;
    this.recovery = recovery;
    this.details = details;
  }

  toJSON(): Record<string, string> {
    const result: Record<string, string> = {
      code: this.code,
      message: this.message,
      recovery: this.recovery,
    };
    if (this.details) result.details = this.details;
    return result;
  }
}

export function errorToJson(error: unknown): Record<string, string> {
  if (error instanceof McpError) return error.toJSON();
  return {
    code: "PAGE_LOAD_FAILED",
    message: error instanceof Error ? error.message : "未知错误",
    recovery: "检查设计平台链接和浏览器状态后重试。",
  };
}
