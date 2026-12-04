import type { AskQuestionAnswer, AskQuestionItem, AskQuestionSummary } from "../src/shared/types.js";

export const ASK_QUESTION_PROTOCOL_PREFIX: string;
export const MAX_ASK_QUESTION_RESPONSE_BYTES: number;

export function normalizeAskQuestionParams(
  raw: unknown
): { title: string; questions: AskQuestionItem[] } | null;

export function parseAskQuestionProtocol(
  placeholder: unknown
): { title: string; questions: AskQuestionItem[] } | null;

export function normalizeAskQuestionAnswers(
  questions: AskQuestionItem[],
  rawAnswers: unknown
): AskQuestionAnswer[] | null;

export function parseAskQuestionResponseValue(
  questions: AskQuestionItem[],
  rawValue: unknown
): { answers: AskQuestionAnswer[] } | null;

export function formatAskQuestionResult(
  payload: AskQuestionSummary | { title?: string; questions: AskQuestionItem[] },
  answers: AskQuestionAnswer[],
  cancelled?: boolean
): string;

export default function registerAskQuestion(pi: unknown): void;
