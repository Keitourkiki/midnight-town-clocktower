// 时钟：生产环境用系统时间；测试与黄金对照可注入假时钟。

let clockSource = null;

/** 注入时钟（返回毫秒时间戳的函数）；传 null 恢复系统时钟。只供测试与离线脚本使用。 */
export function setClock(fn) {
  clockSource = typeof fn === 'function' ? fn : null;
}

/** 当前时间（毫秒）。引擎与服务端一律用它，不直接调用 Date.now()。 */
export function clockNow() {
  return clockSource ? clockSource() : Date.now();
}
