import assert from "node:assert/strict";
import { charOverlap, cjkAnagramOverlap, mwScore } from "../shared/search-score.ts";

// 同字异序 / 漏字：热榜标题《欺妻复妻欺》，用户打成《妻妻复妻妻》。
assert.equal(mwScore("妻妻复妻妻", "欺妻复妻欺") < 9, true, "missing-char query must not be dropped");
assert.ok(mwScore("妻妻复妻妻", "欺妻复妻欺") <= 3, "fuzzy anagram should rank below exact/prefix");
assert.equal(cjkAnagramOverlap("妻妻复妻妻", "欺妻复妻欺"), 1);
assert.equal(cjkAnagramOverlap("妻复妻", "欺妻复妻欺") > 0.75, true, "shorter typo query still matches");
// 常规路径不受影响。
assert.equal(mwScore("欺妻复妻欺", "欺妻复妻欺"), 0);
assert.equal(mwScore("巨人", "进击的巨人"), 2);
assert.equal(mwScore("进击的巨人", "进击的巨人之败北少女（3D）"), 1);
assert.equal(mwScore("one piece", "One Piece"), 0);
// 无关长标题和缺关键字的噪声不能被宽松口径放进来。
assert.equal(mwScore("妻妻复妻妻", "巨乳人妻"), 9);
assert.equal(mwScore("妻妻复妻妻", "双重乐偷妻 ~妻子被偷吃为了报复我把朋友的妻子当做了榨汁机~"), 9);
assert.equal(cjkAnagramOverlap("妻妻复妻妻", "巨乳人妻") < 0.75, true, "repeated 妻 cannot fake anagram coverage");
assert.equal(charOverlap("妻妻复妻妻", "欺妻复妻欺") < 0.75, true, "multiset overlap alone is 0.6");
// 拉丁查询不应被汉字异序逻辑误伤。
assert.equal(mwScore("naruto", "Boruto"), 9);
console.log("Search fuzzy: anagram/missing-char recall and precision passed");
