// 文本清洗等与规则无关的小工具。

/** 玩家名清洗：去掉控制字符和用于标记名字的「」，避免伪造日志格式或注入提示词。 */
export function cleanPlayerName(name, fallback = '旅人') {
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f「」<>]/g, '').trim().slice(0, 16);
  return s || fallback;
}
