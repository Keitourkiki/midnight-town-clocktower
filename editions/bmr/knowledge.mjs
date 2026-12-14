// 开局善良胜率的对数几率先验。拟合时向此表收缩。
export const BMR_ROLE_PRIOR = {
  grandmother: .08, sailor: .08, chambermaid: .24, exorcist: .18, innkeeper: .22,
  gambler: -.07, gossip: .04, courtier: .14, professor: .18, minstrel: .08,
  tealady: .15, pacifist: .1, fool: .12,
  tinker: -.18, moonchild: -.16, goon: -.12, lunatic: -.1,
  godfather: -.21, devilsadvocate: -.24, assassin: -.28, mastermind: -.15,
  zombuul: -.2, pukka: -.13, shabaloth: -.25, po: -.17
};
// 纯随机自对局 bmr39-c，五折交叉验证选择开局模型。
export const BMR_ROLE_STRENGTH = {
  grandmother: 0.18, sailor: 0.1, chambermaid: 0.22, exorcist: 0.28, innkeeper: 0.2,
  gambler: -0.21, gossip: 0.07, courtier: 0.12, professor: 0.07, minstrel: -0.02,
  tealady: 0.14, pacifist: 0.23, fool: 0.14, tinker: -0.07, moonchild: -0.18,
  goon: -0.24, lunatic: -0.04, godfather: -0.02, devilsadvocate: -0.14, assassin: -0.15,
  mastermind: -0.57, zombuul: -0.57, pukka: -0.07, shabaloth: 0, po: -0.11
};
export const BMR_ROLE_STRENGTH_BY_SIZE = {small: {}, mid: {}, big: {}};
export const BMR_SETUP_SCALE = {small: 1.18, mid: 1.2, big: 0.86};
export const BMR_SETUP_BIAS = {5: -0.31, 6: -0.01, 7: -0.08, 8: 0.09, 9: 0.13, 10: -0.08, 11: 0.02, 12: 0.21, 13: -0.32, 14: -0.18, 15: -0.13};
export const bmrSetupGroupOf = n => n <= 7 ? 'small' : n <= 11 ? 'mid' : 'big';
