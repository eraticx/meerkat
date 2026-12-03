import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { MeerkatDatabase } from "../storage/database.js";
import type { ModelProviderService } from "../model/configure.js";
import type { ProjectService } from "../project/service.js";
import { CanvasWorkspace } from "./workspace.js";
import { CanvasExecutionService } from "./execution-service.js";

/** 画布后端入口，独立于 Pi Session 生命周期，共用项目目录互斥及模型注册能力。 */
export class VideoCanvasService {
  public readonly workspace: CanvasWorkspace;
  public readonly executions: CanvasExecutionService;
  public constructor(
    database: MeerkatDatabase,
    projects: ProjectService,
    providers: ModelProviderService,
    runtime: ModelRuntime,
  ) {
    this.workspace = new CanvasWorkspace(database, projects);
    this.executions = new CanvasExecutionService(this.workspace, providers, runtime);
  }
}
