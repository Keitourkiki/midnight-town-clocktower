// 大模型接入（仅服务端，密钥只存在服务器环境变量里，从不下发到浏览器）。
// 兼容所有 OpenAI 风格的 /chat/completions 接口：DeepSeek、通义千问（兼容模式）、Moonshot、智谱、OpenAI 等。
//
// 三种用途，彼此独立：
//   1. 裁定顾问：真人说书人裁定时附上第二意见（LLM_MODE=advise）；无真人说书人时代为裁定（LLM_MODE=decide），
//      但只能在统计模型排序的前几名候选里选，局势仍由统计模型把关。所有候选都已由规则引擎保证合法。
//   2. 黎明旁白（LLM_NARRATION=1）：只给大模型公开信息（第几天、谁死了），不会泄露身份。
//   3. 终局讲述（LLM_SUMMARY，默认开）：对局结束后全员身份已公开，用复盘数据写一段故事。

import { roleName, isPoisoned } from './core.mjs';
import { KNOWLEDGE } from './knowledge.mjs';
import { getTrueRoleDisplayName, scrubNames, redHerringSeat } from './engine.mjs';

export const LLM_PRESETS = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  qwen: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  moonshot: { baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }
};

export function llmConfigFromEnv(env = process.env) {
  const preset = LLM_PRESETS[String(env.LLM_PROVIDER || '').toLowerCase()] || {};
  const baseUrl = String(env.LLM_BASE_URL || preset.baseUrl || '').replace(/\/+$/, '');
  const model = String(env.LLM_MODEL || preset.model || '');
  const apiKey = String(env.LLM_API_KEY || '');
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const int = (v, d) => (v == null || v === '' || !Number.isFinite(Number(v)) ? d : Math.max(0, Math.floor(Number(v))));
  return {
    enabled: Boolean(apiKey && baseUrl && model),
    baseUrl,
    model,
    apiKey,
    mode: env.LLM_MODE === 'decide' ? 'decide' : 'advise',
    timeoutMs: num(env.LLM_TIMEOUT_MS, 8000),
    nightBudgetMs: num(env.LLM_NIGHT_BUDGET_MS, 25000),
    maxConcurrent: num(env.LLM_MAX_CONCURRENCY, 4),
    narration: env.LLM_NARRATION === '1',
    summary: env.LLM_SUMMARY !== '0',
    // 公开部署时的费用护栏：每日调用上限（0 = 不限）、房间解锁码（设置后只有输入过解锁码的房间才用大模型）、
    // 未设解锁码时房间里至少要有几名真人（含真人说书人）才启用，防止单人反复开局刷接口。
    dailyLimit: int(env.LLM_DAILY_LIMIT, 2000),
    roomCode: String(env.LLM_ROOM_CODE || ''),
    minHumans: int(env.LLM_MIN_HUMANS, 4)
  };
}

/** 下发给说书人界面的公开信息（不含密钥、地址与解锁码）。 */
export function publicLlmInfo(cfg) {
  return cfg?.enabled ? { enabled: true, mode: cfg.mode, model: cfg.model, narration: cfg.narration } : null;
}

export class LlmClient {
  constructor({ baseUrl, apiKey, model, timeoutMs = 8000, maxConcurrent = 4, fetchImpl = globalThis.fetch }) {
    Object.assign(this, { baseUrl, apiKey, model, timeoutMs, maxConcurrent, fetchImpl });
    this.active = 0;
    this.queue = [];
    this.jsonUnsupported = false;
  }

  async #slot() {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return;
    }
    await new Promise(r => this.queue.push(r));
    this.active++;
  }

  #release() {
    this.active--;
    this.queue.shift()?.();
  }

  async complete(messages, { json = false, maxTokens = 400, temperature = 0.5, timeoutMs = this.timeoutMs } = {}) {
    await this.#slot();
    try {
      const send = async useJson => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
            body: JSON.stringify({
              model: this.model,
              messages,
              temperature,
              max_tokens: maxTokens,
              ...(useJson ? { response_format: { type: 'json_object' } } : {})
            }),
            signal: ctrl.signal
          });
          const text = await res.text();
          if (!res.ok) {
            const err = new Error(`大模型接口返回 ${res.status}：${text.slice(0, 160)}`);
            err.status = res.status;
            throw err;
          }
          const data = JSON.parse(text);
          return String(data.choices?.[0]?.message?.content || '').trim();
        } catch (e) {
          if (e.name === 'AbortError') throw new Error(`大模型超时（>${timeoutMs}ms）`);
          throw e;
        } finally {
          clearTimeout(timer);
        }
      };
      const wantJson = json && !this.jsonUnsupported;
      try {
        return await send(wantJson);
      } catch (e) {
        // 部分服务商不支持 response_format，自动降级重试一次。
        if (wantJson && e.status === 400) {
          this.jsonUnsupported = true;
          return await send(false);
        }
        throw e;
      }
    } finally {
      this.#release();
    }
  }
}

// ───────────────────────── 提示词 ─────────────────────────

const pct = p => (p == null ? '—' : `${Math.round(p * 100)}%`);

/** 去掉文本里所有玩家与说书人的昵称（「」包裹的、复盘里【3号 昵称】格式的、以及裸露的昵称），只留座位号。 */
function stripNames(text, room) {
  let t = scrubNames(String(text)).replace(/【(\d+)号 [^】]*】/g, '【$1号】');
  const names = [...room.seats.map(s => s.name), room.storyteller?.name].filter(n => n && n.length >= 2);
  for (const n of names.sort((a, b) => b.length - a.length)) t = t.split(n).join('');
  return t;
}

function grimoireText(room) {
  const seats = room.seats.map((s, i) => {
    const flags = [s.occupantType === 'human' ? '真人' : 'AI', s.alive ? '存活' : '死亡'];
    if (isPoisoned(room, i)) flags.push('中毒');
    if (redHerringSeat(room) === i) flags.push('红鲱鱼');
    return `${i + 1}号 ${getTrueRoleDisplayName(s)}（${flags.join('·')}）`;
  });
  const cw = room.coverWorld;
  return [
    `${room.seats.length} 人局，第 ${room.day} ${room.phase === 'night' ? '夜' : '天'}。`,
    ...seats,
    room.bluffs?.length ? `恶魔的不在场伪装：${room.bluffs.join('、')}` : '',
    cw ? `掩护世界（醉酒/中毒玩家的假信息都按这个虚构局面给，保证多晚前后自洽）：恶魔 ${cw.demon + 1}号，邪恶 ${cw.evil.map(i => `${i + 1}号`).join('、')}` : ''
  ].filter(Boolean).join('\n');
}

function ledgerText(room) {
  const lines = [];
  for (const e of room.ledger || []) {
    if (e.t === 'info') {
      const state = e.healthy === false ? '醉/毒' : '健康';
      const truth = e.custom ? '说书人自定义' : e.truthful ? '真' : '假';
      lines.push(`第${e.day}夜 → ${e.seat + 1}号${roleName(e.role)}（${state}，${truth}）：${e.text || ''}`);
    } else if (e.t === 'death') {
      lines.push(`第${e.day}${e.cause === 'night' ? '夜' : '天'} ${e.seat + 1}号死亡（${{ night: '夜间', exec: '处决', virgin: '贞洁者', slayer: '猎手', st: '说书人宣布' }[e.cause] || e.cause}）`);
    } else if (e.t === 'vote') {
      lines.push(`第${e.day}天 提名 ${e.x + 1}号，${e.yes}/${e.alive} 票赞成`);
    } else if (e.t === 'slayer_miss') {
      lines.push(`第${e.day}天 ${e.shooter + 1}号公开开枪射 ${e.x + 1}号，无事发生`);
    }
  }
  return lines.slice(-40).join('\n') || '（暂无）';
}

/**
 * 裁定提示词。只发座位号，不发昵称。
 * decide=true 时只把统计排序前几名的候选交给大模型，并且不给胜率数字：这些候选在统计上同样合适，
 * 让大模型从规则自然度、前后自洽与戏剧性里挑，而不是重复统计模型已经做过的"追目标胜率"。
 */
export function buildDecisionMessages(room, pending, { decide = false, analysis = null } = {}) {
  const pool = [...pending.candidates, ...(pending.more || [])];
  const allowed = decide ? pool.filter(c => pending.advisorKeys.includes(c.key)) : pending.candidates;
  const odds = !decide;
  const cands = allowed.map(c => [
    `- key=${JSON.stringify(c.key)}`,
    c.label,
    c.tag || '',
    c.truthful === false ? '假信息' : '真实/合法',
    odds ? `选后善良胜率约 ${pct(c.pGood)}` : '',
    c.surprise ? `意外度 ${c.surprise}` : '',
    c.cover ? '与掩护世界一致' : '',
    odds && c.key === pending.recommended ? '统计模型推荐' : ''
  ].filter(Boolean).join(' | ')).join('\n');
  const system = [
    '你是桌游《血染钟楼·暗流涌动》的资深说书人顾问，熟悉官方规则与社区说书技巧。',
    '你只能从给出的候选里选一个，并用 JSON 回答：{"key": "候选的 key", "reason": "不超过 60 字的中文理由"}。不要输出其他内容。',
    ...(KNOWLEDGE.llmGuidelines || []).map((g, i) => `${i + 1}. ${g}`)
  ].join('\n');
  const user = [
    '## 魔典（只有你和说书人知道）',
    grimoireText(room),
    '## 已发出的信息与公开事件',
    ledgerText(room),
    ...(odds
      ? [
          '## 统计模型的局势估算',
          analysis ? `善良胜率约 ${pct(analysis.pGood)}；公开信息指向真恶魔的概率 ${pct(analysis.pTrue)}。${(analysis.notes || []).join('；')}` : '（无）',
          `本局说书人风格目标：善良胜率 ${pending.target == null ? '不干预' : pct(pending.target)}`
        ]
      : ['## 说明', '以下候选在统计模型看来对局势的影响相近，请从规则自然度、与已发信息的前后自洽、对玩家的戏剧性里挑一个。']),
    '## 本次裁定',
    `${pending.title}${pending.desc ? `\n${pending.desc}` : ''}`,
    odds ? `当前善良胜率约 ${pct(pending.pBefore)}。候选：` : '候选：',
    cands
  ].join('\n');
  return [{ role: 'system', content: system }, { role: 'user', content: stripNames(user, room) }];
}

export function parseDecision(text, pending, { decide = false } = {}) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('大模型没有返回 JSON');
  const obj = JSON.parse(m[0]);
  const key = obj.key == null ? null : String(obj.key);
  const pool = decide ? pending.advisorKeys : pending.candidates.map(c => c.key);
  if (!pool.includes(key)) throw new Error(`大模型选择了不存在的选项：${key}`);
  return { key, reason: String(obj.reason || '').slice(0, 120) };
}

/** 黎明旁白：只使用公开信息。 */
export function buildNarrationMessages({ day, deaths = [], executed = null, alive }) {
  const facts = [
    `第 ${day} 天黎明。存活 ${alive} 人。`,
    deaths.length ? `昨夜死亡：${deaths.join('、')}。` : '昨夜无人死亡。',
    executed ? `昨天被处决：${executed}。` : ''
  ].filter(Boolean).join('');
  return [
    { role: 'system', content: '你是哥特风格小镇"午夜镇"的说书人。根据给定的公开事实写一段不超过 60 字的中文黎明旁白，营造氛围。不得编造事实，不得暗示任何人的身份或阵营。只输出旁白本身。' },
    { role: 'user', content: facts }
  ];
}

/** 终局讲述：对局结束后身份全部公开。 */
export function buildSummaryMessages(room) {
  const review = room.review || {};
  // 只发座位号：玩家昵称不出服务器。
  const roster = (review.roster || []).map(p => `${p.seat + 1}号：${p.roleName}（${p.align === 'evil' ? '邪恶' : '善良'}，${p.alive ? '存活' : '阵亡'}）`).join('\n');
  const timeline = (review.timeline || []).slice(-30).map(l => `第${l.day}天：${l.text}`).join('\n');
  return [
    { role: 'system', content: '你是《血染钟楼》的说书人。对局刚刚结束，所有身份已经公开。请用不超过 300 字的中文，像讲故事一样复盘这局的关键转折与高光，用"几号"称呼玩家，结尾一句点评双方。只输出正文。' },
    { role: 'user', content: stripNames(`结果：${room.winner}\n## 全员身份\n${roster}\n## 时间线\n${timeline}`, room) }
  ];
}
