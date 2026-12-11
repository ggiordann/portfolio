import type { Scene } from "../ascii/types";

export interface SceneModule {
  createScene(): Scene;
}

/** Each creature lives in its own folder and exports createScene(). */
export const SCENES = {
  octopus: () => import("./octopus/scene"),
} satisfies Record<string, () => Promise<SceneModule>>;

export type SceneName = keyof typeof SCENES;
