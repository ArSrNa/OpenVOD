// 进程启动自检（Next instrumentation：nodejs 运行时每个服务进程执行一次 register）。
//
// 目的：把数据库结构、MASTER_KEYS 与 ffprobe 的问题在**启动日志**里一次说清。
// - 数据库：只探测状态（ADR-0028），建表由首次打开管理端时的 /setup 页触发，
//   部署者能看到「正在初始化数据库」与逐行日志。
// - 「env 里没有」与「值格式非法」必须可区分——否则部署侧明明配了 MK，页面/日志仍只报一句含糊的“未配置”，
//   无从下手。只输出状态与原因，永不打印密钥值（ADR-0006 分层根 / ADR-0015）。
// - ffprobe 缺失只影响「生成元数据」与「水印图片宽高」两条功能（spec.md §2.1 / §10.2），
//   属**告警不阻断**：文件上传、转码发起、播放预览都不依赖它，启动即失败反而误伤主线。
export async function register(): Promise<void> {
  // 仅 nodejs 运行时（edge 编译不加载本逻辑）
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // next build 也会执行 register（静态生成阶段），构建期不能连库 / 建表
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  // 数据库状态探测（ADR-0028）：只读，不在进程内建表。
  // 建表由首次打开管理端时的 /setup 页面触发（POST /api/setup/database），
  // 这样部署者能看到「正在初始化数据库」与逐行日志，而不是启动时静默完成。
  void (async () => {
    try {
      const { probeDatabase } = await import("./lib/database-bootstrap");
      const p = await probeDatabase();
      if (p.ready) console.log("[admin] 数据库表结构已就绪");
      else console.warn(`[admin] 数据库未初始化（${p.kind}），首次打开管理端会自动建表`);
    } catch (e) {
      console.warn(`[admin] 数据库状态探测失败：${(e as Error).message}`);
    }
  })();

  try {
    const { masterKeysDiagnostic, masterKeysSummary } = await import("./lib/master-keys");
    const d = masterKeysDiagnostic();
    if (d.ok) {
      console.log(`[admin] ${masterKeysSummary(d)}`);
    } else {
      console.error(`[admin] ${masterKeysSummary(d)}`);
      console.error(
        "[admin] MK 是 ADR-0006 分层根：admin / worker / delivery 三端必须由同一份环境变量提供" +
          "（格式 版本:64位hex，生成 openssl rand -hex 32）；配置后需重启进程。",
      );
    }
  } catch (e) {
    console.error(`[admin] MASTER_KEYS 启动自检未能执行：${(e as Error).message}`);
  }

  try {
    const { FFPROBE_HINT, probeFFprobeAvailability } = await import("./lib/ffprobe-env");
    const reason = await probeFFprobeAvailability();
    if (reason) {
      console.warn(`[admin] ${reason}——「生成元数据」与「水印图片上传」将返回 500；${FFPROBE_HINT}`);
    } else {
      console.log("[admin] ffprobe 自检通过");
    }
  } catch (e) {
    console.error(`[admin] ffprobe 启动自检未能执行：${(e as Error).message}`);
  }

  // ADR-0029：worker 模式为空操作；admin 模式在后台启动单实例串行执行器。
  try {
    const { startAdminTranscodeRunner } = await import("./lib/transcode-runner");
    await startAdminTranscodeRunner();
  } catch (e) {
    console.error(`[admin] 本地转码执行器启动失败：${(e as Error).message}`);
  }

  // ADR-0031：状态探测开启时在后台启动探测循环；未开启为空操作。
  try {
    const { syncStatusProbeRunner } = await import("./lib/status-probe-runner");
    await syncStatusProbeRunner();
  } catch (e) {
    console.warn(`[admin] 状态探测启动失败：${(e as Error).message}`);
  }
}
