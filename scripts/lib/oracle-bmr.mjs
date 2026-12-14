// 只复用静态角色字典。按夜序重演玩家选择和说书人裁定，再与实际结果逐条比对。
import { BMR_GROUPS, BMR_ROLES } from '../../editions/bmr/roles.mjs';

const first = ['lunatic', 'sailor', 'courtier', 'godfather', 'devilsadvocate', 'pukka', 'grandmother', 'chambermaid'];
const later = ['sailor', 'innkeeper', 'courtier', 'gambler', 'devilsadvocate', 'lunatic', 'exorcist',
  ...BMR_GROUPS.demon, 'assassin', 'godfather', 'professor', 'gossip', 'moonchild', 'grandmother', 'chambermaid'];
const team = r => Object.keys(BMR_GROUPS).find(k => BMR_GROUPS[k].includes(r));
const name = r => BMR_ROLES[r]?.[0];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const outcomes = new Set(['bmr_woke', 'bmr_goon', 'bmr_saved', 'bmr_feign', 'death', 'bmr_revive',
  'bmr_assassin', 'bmr_da', 'bmr_exorcist', 'bmr_shabaloth', 'info', 'bmr_da_saved', 'execution',
  'bmr_minion_executed', 'bmr_mastermind_day']);

export function checkBmrRoom(room) {
  const skip = skipped => ({ checked: 0, skipped, violations: [] });
  if (room.edition !== 'bmr') return skip('不是黯月初升');
  const log = room.ledger || [], roles = room.setupRoles;
  if (log.some(e => e.t === 'bmr_tool' || (e.t === 'death' && e.cause === 'st'))) return skip('魔典工具改过身份、中毒或生死');
  if (!roles?.length || !roles.every(team)) return skip('缺少开局身份');
  const report = { checked: 0, violations: [], healthyInfo: [] };
  const ids = roles.map((_, i) => i);
  const live = new Set(ids), fake = new Set(), used = new Set(), spentVotes = new Set();
  const align = roles.map(r => BMR_ROLES[r][4]);
  const seat = r => roles.indexOf(r);
  const demon = roles.findIndex(r => team(r) === 'demon');
  const setup = log.find(e => e.t === 'bmr_setup');
  const child = setup?.grandchild;
  let day = 0, poison = -1, court = null, minstrelUntil = 0, extension = 0, winner = null;
  let lastShab = [], lastDeaths = [], moon = [], gossip = false, poCharged = false;
  let drunk, goonHit, inn, da, woke, revived, deaths, deathsByDemon, expected, choices;
  const error = (kind, i, reason) => report.violations.push({ day, seat: i, role: roles[i], kind, reason });
  const verify = (ok, kind, i, reason) => {
    report.checked++;
    if (!ok) error(kind, i, reason);
  };
  verify(demon >= 0 && roles.filter(r => team(r) === 'demon').length === 1, 'setup', demon, '恶魔数量');
  if (seat('grandmother') >= 0 && align.filter(a => a === 'good').length > 1) {
    verify(child !== seat('grandmother') && align[child] === 'good', 'setup', child, '孙子必须是其他善良玩家');
  }
  const visible = i => live.has(i) && !fake.has(i);
  const neighbors = i => [...new Set([-1, 1].map(dir => {
    for (let j = 1; j < roles.length; j++) {
      const x = (i + j * dir + roles.length) % roles.length;
      if (visible(x)) return x;
    }
  }).filter(Number.isInteger))];
  // 先算短效醉酒，再算侍臣与普卡。吟游诗人的持续效果取决于排除自身效果后的健康状态。
  function sick(i, ignoreMinstrel = false) {
    const minstrel = seat('minstrel'), courtier = seat('courtier'), pukka = seat('pukka');
    const all = !ignoreMinstrel && minstrelUntil >= day && live.has(minstrel) && !sick(minstrel, true);
    const short = x => (all && x !== minstrel) || drunk.some(([by, target]) =>
      x === target && (roles[by] === 'goon' || live.has(by)));
    const activePoison = live.has(pukka) && !short(pukka);
    const activeCourt = court && court.until > day && live.has(courtier) && !short(courtier)
      && !(activePoison && poison === courtier && court.target !== pukka);
    return Boolean(short(i) || (activeCourt && court.target === i)
      || (activePoison && poison === i && !(activeCourt && court.target === pukka)));
  }
  const active = i => live.has(i) && !sick(i);
  function hit(by, target) {
    if (goonHit || roles[target] !== 'goon' || !active(target)) return false;
    goonHit = true;
    align[target] = align[by];
    drunk.push([target, by]);
    expected.push({ t: 'bmr_goon', by, target, align: align[by] });
    return true;
  }
  function protection(i, cause) {
    if (fake.has(i)) return null;
    if (roles[i] === 'sailor' && active(i)) return 'sailor';
    const tea = seat('tealady');
    if (active(tea)) {
      const ns = neighbors(tea);
      if (ns.length === 2 && ns.includes(i) && ns.every(x => align[x] === 'good')) return 'tealady';
    }
    if (cause === 'night' && inn.includes(i) && live.has(seat('innkeeper'))) return 'innkeeper';
    if (roles[i] === 'fool' && active(i) && !used.has(i)) return 'fool';
    return null;
  }
  function kill(i, by, cause = 'night') {
    if (!live.has(i)) return;
    const save = roles[by] === 'assassin' ? null : protection(i, cause);
    if (save) {
      if (save === 'fool') used.add(i);
      expected.push({ t: 'bmr_saved', seat: i, by: save });
      return;
    }
    const feign = roles[i] === 'zombuul' && !fake.has(i) && active(i);
    expected.push({ t: feign ? 'bmr_feign' : 'death', seat: i, cause, ...(cause === 'exec' && !feign ? {} : { by }) });
    if (feign) fake.add(i);
    else {
      live.delete(i);
      fake.delete(i);
      if (by === demon) deathsByDemon.add(i);
    }
    deaths.push(i);
  }
  function revive(i, by) {
    if (live.has(i)) return;
    live.add(i);
    used.delete(i);
    spentVotes.delete(i);
    revived.add(i);
    expected.push({ t: 'bmr_revive', seat: i, by });
  }
  function info(i, ev, text) {
    expected.push({ t: 'info', seat: i, role: roles[i], healthy: !sick(i), ...(!sick(i) ? { ev, text } : {}) });
  }
  function compare(events) {
    const actual = events.filter(e => outcomes.has(e.t) && !(e.t === 'info' && e.custom && e.healthy == null));
    for (let k = 0; k < Math.max(actual.length, expected.length); k++) {
      const a = actual[k], b = expected[k];
      const ok = a && b && Object.keys(b).every(key => same(a[key], b[key]));
      verify(ok, b?.t ?? a.t, b?.seat ?? a?.seat, ok ? '' : '应为 ' + JSON.stringify(b) + '，记录为 ' + JSON.stringify(a));
      if (ok && b.t === 'info' && b.healthy) report.healthyInfo.push(log.indexOf(a));
    }
    for (const e of choices) error(e.t, e.seat, '无合法来源的裁定');
    expected = [];
  }
  function take(t, i, by = false) {
    const e = choices.find(x => x.t === t && (by ? x.by : x.seat) === i);
    verify(!!e, t, i, '缺少裁定');
    if (e) choices.splice(choices.indexOf(e), 1);
    return e || {};
  }
  function night(events) {
    const acts = new Map(events.filter(e => e.t === 'act').map(e => [e.seat, e]));
    const previous = lastShab;
    lastShab = [];
    let blocked = false;
    const tinker = seat('tinker');
    for (const e of events.filter(e => e.t === 'bmr_tinker_pending')) {
      verify(e.seat === tinker && active(tinker), e.t, e.seat, '修补匠不可发动');
      kill(tinker, tinker);
    }
    for (const role of day === 1 ? first : later) {
      const i = seat(role);
      if (i < 0) continue;
      if (role === 'moonchild') {
        for (const x of moon) if (!sick(i)) kill(x, i);
        continue;
      }
      if (!live.has(i)) continue;
      const act = acts.get(i);
      const ts = blocked && i === demon ? [] : act?.targets || [];
      const x = ts[0], guess = act?.chars?.[0];
      if (ts.length || guess) {
        verify(ts.every(j => ids.includes(j)) && new Set(ts).size === ts.length, 'act', i, '选择越界或重复');
        verify(!used.has(i) || !['assassin', 'courtier', 'professor'].includes(role), 'act', i, '重复发动一次性能力');
        woke.add(i);
        expected.push({ t: 'bmr_woke', seat: i });
        if (!['assassin', 'shabaloth', 'pukka', 'po'].includes(role)) ts.forEach(j => hit(i, j));
      }
      if (role === 'sailor' || role === 'innkeeper') {
        if (!active(i) || !ts.length) continue;
        if (role === 'innkeeper') inn = ts;
        const target = take('bmr_drunk', i, true).seat;
        verify(ts.includes(target) || (role === 'sailor' && target === i), 'drunk', i, '醉酒对象不在范围内');
        drunk.push([i, target]);
      } else if (role === 'courtier' && guess) {
        used.add(i);
        if (active(i) && seat(guess) >= 0) court = { target: seat(guess), until: day + 3 };
      } else if (role === 'devilsadvocate' && x != null) {
        expected.push({ t: 'bmr_da', seat: i, target: x, healthy: active(i) });
        if (active(i)) da = x;
      } else if (role === 'gambler' && x != null && active(i) && guess && roles[x] !== guess) {
        kill(i, i);
      } else if (role === 'exorcist' && x != null) {
        blocked = active(i) && x === demon && live.has(demon);
        expected.push({ t: 'bmr_exorcist', seat: i, target: x, blocked });
      } else if (role === 'pukka') {
        if (active(i) && poison >= 0) { kill(poison, i); poison = -1; }
        if (x != null && live.has(i) && !hit(i, x) && active(i)) poison = x;
      } else if (role === 'zombuul') {
        if (lastDeaths.length === 0 && active(i) && x != null) kill(x, i);
      } else if (role === 'po' || role === 'shabaloth') {
        if (role === 'shabaloth' && active(i)) {
          const dead = previous.filter(j => !live.has(j));
          if (dead.length) {
            const target = take('bmr_regurgitate', i).target;
            if (target != null) {
              verify(dead.includes(target), 'bmr_regurgitate', i, '反刍目标不合法');
              revive(target, i);
            }
          }
          if (!blocked && ts.length === 2) {
            lastShab = ts;
            expected.push({ t: 'bmr_shabaloth', seat: i, targets: ts });
          }
        }
        if (blocked) continue;
        if (role === 'po') {
          verify(poCharged ? ts.length === 3 : ts.length <= 1, 'po', i, '蓄力与目标数不符');
          poCharged = !ts.length;
        }
        for (const j of ts) {
          if (hit(i, j)) break;
          // 已发出的多目标攻击会继续结算，哪怕前一击命中自己。
          if (!sick(i)) kill(j, i);
        }
      } else if (role === 'assassin' && x != null) {
        used.add(i);
        const enabled = active(i);
        expected.push({ t: 'bmr_assassin', seat: i, target: x });
        hit(i, x);
        if (enabled) kill(x, i);
      } else if (role === 'godfather') {
        if (x != null && active(i) && lastDeaths.some(j => team(roles[j]) === 'outsider')) kill(x, i);
        if (day === 1 || revived.has(i)) {
          const os = BMR_GROUPS.outsider.filter(r => roles.includes(r)).map(name);
          info(i, null, '【教父】' + (os.length ? '在场的外来者有：' + os.join('、') + '。' : '没有外来者在场。'));
        }
      } else if (role === 'professor' && x != null) {
        used.add(i);
        if (active(i) && team(roles[x]) === 'townsfolk') revive(x, i);
      } else if (role === 'gossip' && gossip && active(i)) {
        const target = take('bmr_gossip_death', i).target;
        if (target != null) {
          verify(live.has(target) && !protection(target, 'night'), 'gossip', i, '不合法的造谣者死亡目标');
          kill(target, i);
        }
      } else if (role === 'grandmother' && child != null) {
        if (active(i) && deathsByDemon.has(child)) kill(i, i);
        if (day === 1 || revived.has(i)) info(i, { k: 'bmr_grandmother', child, role: roles[child] },
          '【祖母】你的孙子是 ' + (child + 1) + ' 号【' + name(roles[child]) + '】。');
      } else if (role === 'chambermaid' && ts.length === 2) {
        const count = ts.filter(j => woke.has(j)).length;
        info(i, { k: 'bmr_chambermaid', pair: ts, count }, '【侍女】你选择的玩家中有 ' + count + ' 人今晚因自身能力被唤醒。');
      }
    }
    for (const e of events.filter(e => e.t === 'bmr_tinker')) {
      verify(e.seat === tinker && active(tinker), e.t, e.seat, '修补匠不能发动');
      kill(tinker, tinker);
    }
    compare(events);
  }

  function statement(q) {
    const evil = i => align[i] === 'evil';
    switch (q.k) {
      case 'align_is': return align[q.seat] === q.align;
      case 'role_is': return roles[q.seat] === q.role;
      case 'team_is': return team(roles[q.seat]) === q.team;
      case 'same_align': return align[q.a] === align[q.b];
      case 'role_in_play': return roles.includes(q.role);
      case 'demon_is_role': return live.has(demon) && roles[demon] === q.role;
      case 'demon_among': return live.has(demon) && q.seats.includes(demon);
      case 'evil_count_among': return q.seats.filter(evil).length === q.n;
      case 'outsider_count': return roles.filter(r => team(r) === 'outsider').length === q.n;
      case 'evil_neighbors': return neighbors(q.seat).filter(evil).length === q.n;
      case 'dead_evil_count': return ids.filter(i => !live.has(i) && evil(i)).length === q.n;
      case 'minion_next_to_demon': return [-1, 1].some(d => team(roles[(demon + d + roles.length) % roles.length]) === 'minion');
      default: return null;
    }
  }
  function execute(i) {
    const before = live.has(i);
    if (before) {
      if (da === i && active(seat('devilsadvocate'))) {
        expected.push({ t: 'bmr_da_saved', seat: i, by: seat('devilsadvocate') });
      } else if (align[i] === 'good' && active(seat('pacifist')) && take('bmr_pacifist', i).save) {
        expected.push({ t: 'bmr_saved', seat: i, by: 'pacifist' });
      } else kill(i, null, 'exec');
    }
    const died = before && !live.has(i);
    expected.push({ t: 'execution', seat: i, died });
    if (died && team(roles[i]) === 'minion') {
      expected.push({ t: 'bmr_minion_executed', seat: i });
      if (active(seat('minstrel'))) minstrelUntil = day + 1;
    }
    if (died && i === demon && active(seat('mastermind'))) extension = day;
  }
  function daytime(events) {
    let high = 0, block = null;
    moon = [];
    gossip = false;
    for (const e of events) {
      const i = e.seat;
      if (e.t === 'bmr_gossip') {
        const truth = e.statement ? statement(e.statement) : e.truth;
        verify(e.truth === truth && e.gossip === (roles[i] === 'gossip'), e.t, i, '声明判定错误');
        if (roles[i] === 'gossip') gossip = truth;
      }
      if (e.t === 'bmr_tinker') {
        verify(roles[i] === 'tinker' && active(i) && e.manual, e.t, i, '白天修补匠死亡不合法');
        kill(i, i, 'day');
      }
      if (e.t !== 'vote') continue;
      const n = ids.filter(visible).length;
      verify(e.alive === n && e.yes === e.voters?.length && new Set(e.voters).size === e.yes &&
        e.voters.every(v => ids.includes(v) && !spentVotes.has(v)), 'vote', e.x, '投票数或幽灵票不符');
      for (const v of e.voters || []) if (!visible(v)) spentVotes.add(v);
      if (e.yes >= Math.ceil(n / 2) && e.yes >= high) {
        block = e.yes === high ? null : e.x;
        high = e.yes;
      }
    }
    if (block != null) execute(block);
    for (const e of events.filter(e => e.t === 'bmr_moonchild')) {
      const good = align[e.target] === 'good';
      verify(roles[e.seat] === 'moonchild' && deaths.includes(e.seat) && e.seat !== e.target && e.good === good,
        e.t, e.seat, '月之子选择或阵营错误');
      if (good) moon.push(e.target);
    }
    lastDeaths = deaths.slice(nightCount);
    if (extension && day === extension + 1) {
      const loser = block == null ? null : align[block];
      winner = loser === 'good' ? 'evil' : 'good';
      expected.push({ t: 'bmr_mastermind_day', seat: block, loser, winner });
    }
    compare(events);
  }
  const terminal = () => extension ? null : !live.has(demon) ? 'good' : live.size <= 2 ? 'evil' : null;
  const rulings = ['bmr_drunk', 'bmr_gossip_death', 'bmr_regurgitate', 'bmr_pacifist'];
  let nightCount;
  const days = new Map();
  for (const e of log) {
    if (e.t === 'bmr_setup') continue;
    if (!days.has(e.day)) days.set(e.day, []);
    days.get(e.day).push(e);
  }
  for (const [d, events] of days) {
    verify(!winner && d === day + 1, 'phase', null, '胜负已定或日期不连续');
    day = d;
    const dawn = events.findIndex(e => e.t === 'phase' && e.phase === 'day');
    if (dawn < 0) { error('phase', null, '缺少黎明'); break; }
    const before = events.slice(0, dawn), after = events.slice(dawn + 1);
    drunk = []; goonHit = false; inn = []; da = -1;
    woke = new Set(); revived = new Set(); deaths = []; deathsByDemon = new Set();
    expected = [];
    choices = before.filter(e => rulings.includes(e.t));
    night(before);
    nightCount = deaths.length;
    winner = terminal();
    if (winner) {
      verify(!after.length, 'phase', null, '黎明胜负已定后仍继续对局');
      continue;
    }
    choices = after.filter(e => rulings.includes(e.t));
    daytime(after);
    winner ??= terminal();
  }
  const prefix = winner === 'good' ? '善良阵营获胜' : '邪恶阵营获胜';
  verify(winner && room.winner?.startsWith(prefix), 'winner', null, '终局与账本不符，预期 ' + (winner || '尚未结束'));
  return report;
}
