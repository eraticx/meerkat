import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { canvasLayoutSchema, type CanvasLayout } from "@meerkat/protocol";
import { ApiServiceError } from "../server/errors.js";
import { syncProjectDirectory } from "../project/file-durability.js";
import { assertCanvasBudget, readCanvasYaml, writeCanvasYaml } from "./yaml.js";

/** 独立布局文件，必须由项目互斥边界保护写入；损坏时拒绝保存，绝不按缺失处理。 */
export class CanvasLayoutStore {
  /** 读取布局或返回未保存的初始视口；只对真正不存在的文件使用 revision 0。 */
  public async read(root: string): Promise<CanvasLayout> {
    try {
      const file = await open(
        join(await this.directory(root, false), "layout.yaml"),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > 128 * 1024) throw new Error("layout budget");
        return readCanvasYaml(await file.readFile("utf8"), canvasLayoutSchema, 128 * 1024);
      } finally {
        await file.close();
      }
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return { revision: 0, positions: {}, groups: [], viewport: { x: 0, y: 0, zoom: 1 } };
      throw new ApiServiceError(
        "STORAGE_CONSISTENCY_ERROR",
        "画布布局不可读取或已损坏，请保留文件后修复。",
      );
    }
  }

  /** 在调用方持有项目互斥时按独立版本原子替换布局；版本冲突保留原文件与客户端草稿。 */
  public async save(root: string, revision: number, value: CanvasLayout): Promise<CanvasLayout> {
    const current = await this.read(root);
    if (current.revision !== revision || value.revision !== revision)
      throw new ApiServiceError(
        "CANVAS_CONFLICT",
        "布局已变化，本地布局已保留，请重新加载后合并。",
      );
    const layout = canvasLayoutSchema.parse({ ...value, revision: revision + 1 });
    assertCanvasBudget(layout, 128 * 1024);
    const directory = await this.directory(root, true);
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    try {
      const file = await open(temporary, "wx", 0o600);
      try {
        await file.writeFile(writeCanvasYaml(layout));
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, join(directory, "layout.yaml"));
      await syncProjectDirectory(directory);
      return layout;
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  private async directory(root: string, create: boolean): Promise<string> {
    let directory = root;
    for (const part of [".meerkat", "video-canvas"]) {
      const parent = directory;
      directory = join(directory, part);
      if (create) {
        try {
          await mkdir(directory, { mode: 0o700 });
          await syncProjectDirectory(parent);
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        }
      }
      if ((await realpath(directory)) !== directory) throw new Error("linked layout directory");
    }
    return directory;
  }
}
