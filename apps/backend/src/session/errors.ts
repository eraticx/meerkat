/** Signals that a Pi Session does not exist in the Meerkat index. */
export class SessionNotFoundError extends Error {}

/** 排序请求与当前分组的完整会话集合不一致。 */
export class SessionOrderConflictError extends Error {}

/** Signals that an exclusive Pi Session operation is already active. */
export class SessionBusyError extends Error {}

/** 请求目标已过期、已停止或不满足当前活动分支的续写条件。 */
export class SessionContinuationInvalidError extends Error {}

/** Signals that incremental Entry loading referenced a stale or unknown cursor. */
export class SessionEntryCursorInvalidError extends Error {}

/** Signals that a requested Meerkat model is unavailable. */
export class SessionModelNotFoundError extends Error {}

/** Signals that an Extension UI response no longer has a pending request. */
export class SessionUiRequestExpiredError extends Error {}

/** Signals that a message replacement does not target the active branch's latest user message. */
export class SessionMessageReplacementError extends Error {}
