export declare const STAGE_SKILLS_COMMAND: "pi-studio-stage-skills";
export declare const WORKFLOW_SKILLS_ENTRY: "pi-studio:workflow-skills";
export declare function stripSkillFrontmatter(raw: unknown): string;
export declare function extractLeadingSkillInvocations(inputText: string): { names: string[]; rest: string };
export declare function formatExpandedSkillBlock(name: string, filePath: string, rawContent: string): string;
export declare function bindWorkflowSkills(pi: unknown, prompt: string): void;
export default function multiSkillExtension(pi: unknown): void;
