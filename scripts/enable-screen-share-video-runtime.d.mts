export type TaskContainer = {
  name: string;
  environment?: Array<{ name: string; value: string }>;
  secrets?: Array<{ name: string; valueFrom: string }>;
};
export type TaskDefinition = { containerDefinitions?: TaskContainer[] } & Record<string, unknown>;
export type ScreenShareVideoRequest = { containerName: string; secretArn: string };

export const SCREEN_SHARE_SECRET_NAME: "CLOUDFLARE_REALTIME_CREDENTIALS";
export function screenShareSecretArn(context: { region: string; accountId: string; project: string; environment: string }): string;
export function addScreenShareVideo<T extends TaskDefinition>(taskDefinition: T, request: ScreenShareVideoRequest): T;
export function assertScreenShareVideo(taskDefinition: TaskDefinition, request: ScreenShareVideoRequest): void;
