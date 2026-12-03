import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, realpath, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";

import {
  imageMediaTypeSchema,
  compactUuidSchema,
  MAX_GENERATED_VIDEO_BYTES,
  videoAssetSchema,
  type VideoAsset,
} from "@meerkat/protocol";

import { validateImageBytes } from "../image-generation/image-bytes.js";
import { ApiServiceError } from "../server/errors.js";
import { syncProjectDirectory } from "./file-durability.js";

/** 项目图片、音频、生成视频及回执存储，不参与聊天临时附件的垃圾清理。 */
export class VideoAssetStore {
  /** 校验后原子落盘；可传已入库的 assetId 幂等发布，同 ID 的不同内容拒绝覆盖。 */
  public async put(
    root: string,
    fileName: string,
    mediaType: string,
    data: Buffer,
    assetId?: string,
  ): Promise<VideoAsset> {
    const id = compactUuidSchema.parse(assetId ?? randomUUID().replaceAll("-", ""));
    let dimensions: { width: number; height: number } | undefined;
    try {
      if (imageMediaTypeSchema.safeParse(mediaType).success) {
        dimensions = validateImageBytes(
          { type: "image", mimeType: mediaType, data: data.toString("base64") },
          24 * 1024 * 1024,
        );
      } else if (
        mediaType === "video/mp4"
          ? !isValidMp4(data)
          : data.length > 24 * 1024 * 1024 || !validAudio(mediaType, data)
      ) {
        throw new Error("invalid media");
      }
    } catch {
      throw new ApiServiceError(
        "INVALID_REQUEST",
        "素材格式无效或文件不完整，请检查图片、音频或 MP4 文件。",
      );
    }
    const asset = videoAssetSchema.parse({
      id,
      fileName: basename(fileName).slice(0, 255) || "素材",
      mediaType,
      size: data.length,
      ...dimensions,
    });
    const directory = await this.directory(root, true);
    const stored = await this.readJson(root, `asset-${id}`);
    if (stored !== null) {
      const metadata = videoAssetSchema.safeParse(stored);
      if (!metadata.success || JSON.stringify(metadata.data) !== JSON.stringify(asset))
        throw new ApiServiceError(
          "CANVAS_EXECUTION_CONFLICT",
          "预分配素材身份已有不同元数据，拒绝覆盖。",
        );
      const existing = await this.get(root, id);
      if (JSON.stringify(existing.asset) !== JSON.stringify(asset) || !existing.data.equals(data))
        throw new ApiServiceError(
          "CANVAS_EXECUTION_CONFLICT",
          "预分配素材身份已被其他内容使用，拒绝覆盖。",
        );
      return existing.asset;
    }
    // 元数据尚未落盘的原文件也受同 ID 内容保护，恢复不能覆盖其他字节。
    let existingData = false;
    try {
      const previous = await open(
        join(directory, `${id}.data`),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const info = await previous.stat();
        if (
          !info.isFile() ||
          info.size !== data.length ||
          !(await previous.readFile()).equals(data)
        )
          throw new ApiServiceError(
            "CANVAS_EXECUTION_CONFLICT",
            "原素材身份已有不同文件内容，拒绝覆盖。",
          );
        existingData = true;
      } finally {
        await previous.close();
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    try {
      if (!existingData) {
        const file = await open(temporary, "wx", 0o600);
        try {
          await file.writeFile(data);
          await file.sync();
        } finally {
          await file.close();
        }
        // 素材 ID 来自已提交批次，中断恢复沿用原文件身份。
        await rename(temporary, join(directory, `${asset.id}.data`));
      }
      await syncProjectDirectory(directory);
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
    await this.writeJson(root, `asset-${asset.id}`, asset);
    return asset;
  }

  /** 对账已写字节但缺失元数据的图片；只恢复原 ID，不创建新身份或调用模型。 */
  public async recoverImage(root: string, id: string, fileName: string): Promise<VideoAsset> {
    compactUuidSchema.parse(id);
    const metadata = await this.readJson(root, `asset-${id}`);
    if (metadata !== null) return (await this.get(root, id)).asset;
    const file = await open(
      join(await this.directory(root, false), `${id}.data`),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    let data: Buffer;
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 24 * 1024 * 1024) throw new Error("invalid image");
      data = await file.readFile();
    } finally {
      await file.close();
    }
    const mediaType = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ? "image/png"
      : data[0] === 0xff && data[1] === 0xd8
        ? "image/jpeg"
        : /^GIF8[79]a$/.test(data.toString("ascii", 0, 6))
          ? "image/gif"
          : "image/webp";
    const extension =
      mediaType === "image/jpeg"
        ? "jpg"
        : mediaType === "image/webp"
          ? "webp"
          : mediaType === "image/gif"
            ? "gif"
            : "png";
    return this.put(root, fileName.replace(/\.[^.]+$/, "") + `.${extension}`, mediaType, data, id);
  }

  /** 对账原 MP4 身份。文件尚未落盘返回 null，元数据或字节损坏时拒绝恢复。 */
  public async recoverVideo(
    root: string,
    id: string,
    fileName: string,
  ): Promise<VideoAsset | null> {
    compactUuidSchema.parse(id);
    if ((await this.readJson(root, `asset-${id}`)) !== null) {
      return (await this.getVideo(root, id)).asset;
    }
    try {
      const file = await open(
        join(await this.directory(root, false), `${id}.data`),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      let data: Buffer;
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_GENERATED_VIDEO_BYTES)
          throw new ApiServiceError("INVALID_REQUEST", "项目 MP4 素材无效。");
        data = await file.readFile();
      } finally {
        await file.close();
      }
      return await this.put(root, fileName, "video/mp4", data, id);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  /** 按项目内素材 ID 读取内容，禁止通过符号链接读取项目以外的文件。 */
  public async get(root: string, id: string): Promise<{ asset: VideoAsset; data: Buffer }> {
    try {
      compactUuidSchema.parse(id);
      const asset = videoAssetSchema.parse(await this.readJson(root, `asset-${id}`));
      if (asset.id !== id) throw new Error("asset identity mismatch");
      const directory = await this.directory(root, false);
      const file = await open(
        join(directory, `${id}.data`),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size !== asset.size) throw new Error("invalid asset");
        const data = await file.readFile();
        if (data.length !== asset.size) throw new Error("invalid asset");
        return { asset, data };
      } finally {
        await file.close();
      }
    } catch {
      throw new ApiServiceError("ATTACHMENT_NOT_FOUND", "项目素材不存在或文件已不可用。");
    }
  }

  /** 读取并校验已发布 MP4，用于发布对账和目录重绑。 */
  public async getVideo(root: string, id: string): Promise<{ asset: VideoAsset; data: Buffer }> {
    const stored = await this.get(root, id);
    if (stored.asset.mediaType !== "video/mp4" || !isValidMp4(stored.data))
      throw new ApiServiceError("INVALID_REQUEST", "所选素材必须是可用的 MP4 视频。");
    return stored;
  }

  /** 只检查元数据及可读文件尺寸，不在列表中读取媒体正文。 */
  public async available(root: string, id: string): Promise<boolean> {
    try {
      compactUuidSchema.parse(id);
      const asset = videoAssetSchema.parse(await this.readJson(root, `asset-${id}`));
      if (asset.id !== id) return false;
      const file = await open(
        join(await this.directory(root, false), `${id}.data`),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const info = await file.stat();
        return info.isFile() && info.size === asset.size;
      } finally {
        await file.close();
      }
    } catch {
      return false;
    }
  }

  /** 读取可用素材元数据供列表预览；不把所有原图载入内存，使用时仍须校验字节。 */
  public async describe(root: string, id: string): Promise<VideoAsset> {
    compactUuidSchema.parse(id);
    const asset = videoAssetSchema.parse(await this.readJson(root, `asset-${id}`));
    if (asset.id !== id || !(await this.available(root, id)))
      throw new ApiServiceError("ATTACHMENT_NOT_FOUND", "项目素材文件不可用。");
    return asset;
  }

  /** 枚举指定命名空间内的元数据名称；目录缺失为空，其他读取错误保持可见。 */
  public async listJsonNames(root: string, prefix: string): Promise<string[]> {
    try {
      const entries = await readdir(await this.directory(root, false), { withFileTypes: true });
      return entries
        .filter((entry) => entry.name.startsWith(prefix) && entry.name.endsWith(".json"))
        .map((entry) => entry.name.slice(0, -5));
    } catch (error) {
      if (isMissing(error)) return [];
      throw new ApiServiceError("INVALID_REQUEST", "无法读取项目图片历史，请检查项目目录。");
    }
  }

  /** 读取生成回执或素材元数据；不存在时返回 null，损坏文件不会被视为空记录。 */
  public async readJson(root: string, name: string): Promise<unknown> {
    try {
      const directory = await this.directory(root, false);
      const file = await open(
        join(directory, `${name}.json`),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > 128 * 1024) throw new Error("invalid metadata");
        return JSON.parse(await file.readFile("utf8")) as unknown;
      } finally {
        await file.close();
      }
    } catch (error) {
      if (isMissing(error)) return null;
      throw new ApiServiceError("INVALID_REQUEST", "无法读取角色素材记录，请检查项目目录。");
    }
  }

  /** 原子写入小型元数据；回执先于付费请求持久化，避免丢失提交身份。 */
  public async writeJson(root: string, name: string, value: unknown): Promise<void> {
    const content = JSON.stringify(value);
    if (Buffer.byteLength(content) > 128 * 1024)
      throw new ApiServiceError("INVALID_REQUEST", "图片记录超过容量限制，请缩短镜头或角色描述。");
    const directory = await this.directory(root, true);
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    try {
      const file = await open(temporary, "wx", 0o600);
      try {
        await file.writeFile(content, "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, join(directory, `${name}.json`));
      await syncProjectDirectory(directory);
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  private async directory(root: string, create: boolean): Promise<string> {
    let directory = root;
    for (const part of [".meerkat", "video-assets"]) {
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
      if ((await realpath(directory)) !== directory) throw new Error("invalid media directory");
    }
    return directory;
  }
}

/** 检查顶层 MP4 box 边界与必需容器块，不解码或重新编码视频。 */
export function isValidMp4(data: Buffer): boolean {
  if (data.length < 24 || data.length > MAX_GENERATED_VIDEO_BYTES) return false;
  const required = new Set(["ftyp", "moov", "mdat"]);
  let offset = 0;
  while (offset < data.length) {
    if (data.length - offset < 8) return false;
    const type = data.toString("ascii", offset + 4, offset + 8);
    let size = data.readUInt32BE(offset);
    let header = 8;
    if (size === 1) {
      if (data.length - offset < 16) return false;
      const extended = data.readBigUInt64BE(offset + 8);
      if (extended > BigInt(data.length)) return false;
      size = Number(extended);
      header = 16;
    } else if (size === 0) size = data.length - offset;
    if (size < header || offset + size > data.length) return false;
    required.delete(type);
    offset += size;
  }
  return required.size === 0;
}

/** 仅接受浏览器可试听的常见音频容器，声明 MIME 必须与文件签名相符。 */
function validAudio(mediaType: string, data: Buffer): boolean {
  if (data.length < 12) return false;
  if (mediaType === "audio/wav")
    return data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WAVE";
  if (mediaType === "audio/ogg") return data.toString("ascii", 0, 4) === "OggS";
  if (mediaType === "audio/mp4") return data.toString("ascii", 4, 8) === "ftyp";
  return (
    mediaType === "audio/mpeg" &&
    (data.toString("ascii", 0, 3) === "ID3" ||
      (data[0] === 0xff && ((data[1] ?? 0) & 0xe0) === 0xe0))
  );
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
