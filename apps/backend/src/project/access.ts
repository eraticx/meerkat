import { ApiServiceError } from "../server/errors.js";

/** 项目业务互斥与目录使用权；未知执行释放业务锁后，在途回调仍保留目录使用权。 */
export class ProjectAccess {
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly readers = new Map<string, number>();
  private directoryBlocked: (projectId: string) => boolean = () => false;
  private directoryValidator: (projectId: string, root: string) => Promise<void> = async () => {};
  private deletionBlocked: (projectId: string) => boolean = () => false;

  /** 按项目串行执行检查与修改；其他项目不互相阻塞，失败后仍释放队列。 */
  public async use<T>(projectId: string, task: () => T | Promise<T>): Promise<T> {
    const previous = this.tails.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    this.tails.set(projectId, next);
    try {
      return await next;
    } finally {
      if (this.tails.get(projectId) === next) this.tails.delete(projectId);
    }
  }

  /** 注册持久化占用检查与重绑素材校验；启动恢复完成前 HTTP 尚未开放。 */
  public configureCanvas(guard: {
    occupied: (projectId: string) => boolean;
    hasData: (projectId: string) => boolean;
    validate: (projectId: string, root: string) => Promise<void>;
  }): void {
    this.directoryBlocked = guard.occupied;
    this.deletionBlocked = guard.hasData;
    this.directoryValidator = guard.validate;
  }

  /** 持有本进程可能发布结果的原目录；返回幂等释放函数，不随结束观察提前释放。 */
  public retainDirectory(projectId: string): () => void {
    this.readers.set(projectId, (this.readers.get(projectId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (this.readers.get(projectId) ?? 1) - 1;
      if (remaining) this.readers.set(projectId, remaining);
      else this.readers.delete(projectId);
    };
  }

  /** 必须在 use 内调用；拒绝活动执行、待对账结果及本进程迟到回调占用的目录变更。 */
  public async assertRelink(projectId: string, root: string): Promise<void> {
    if (this.readers.has(projectId) || this.directoryBlocked(projectId))
      throw new ApiServiceError(
        "CANVAS_BUSY",
        "项目仍有活动执行、待保存结果或在途调用，暂不能更换目录。",
      );
    await this.directoryValidator(projectId, root);
  }

  /** 已有画布历史的项目不支持彻底删除；归档仍可使用，保留在途及历史产物。 */
  public assertDelete(projectId: string): void {
    if (
      this.readers.has(projectId) ||
      this.directoryBlocked(projectId) ||
      this.deletionBlocked(projectId)
    )
      throw new ApiServiceError(
        "CANVAS_BUSY",
        "项目已有画布数据或在途执行，请使用归档保留内容；当前不支持彻底删除画布项目。",
      );
  }
}
