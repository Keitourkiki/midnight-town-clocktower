// 开局善良胜率的对数几率先验。待独立随机局校准时按人数段替换。
export const BMR_ROLE_PRIOR = {
  grandmother: .08, sailor: .08, chambermaid: .24, exorcist: .18, innkeeper: .22,
  gambler: -.07, gossip: .04, courtier: .14, professor: .18, minstrel: .08,
  tealady: .15, pacifist: .1, fool: .12,
  tinker: -.18, moonchild: -.16, goon: -.12, lunatic: -.1,
  godfather: -.21, devilsadvocate: -.24, assassin: -.28, mastermind: -.15,
  zombuul: -.2, pukka: -.13, shabaloth: -.25, po: -.17
};
export const BMR_ROLE_STRENGTH = { ...BMR_ROLE_PRIOR };
export const BMR_SETUP_BIAS = { 5: .11, 6: .21, 7: -.12, 8: .02, 9: .16, 10: -.18, 11: -.04, 12: .1, 13: -.22, 14: -.08, 15: .06 };
export const bmrSetupGroupOf = n => n <= 7 ? 'small' : n <= 11 ? 'mid' : 'big';
