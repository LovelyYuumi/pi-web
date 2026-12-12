// Mutate a disposable copy of a compiled Studio module. The original code is the repair oracle.
export const tasks = [
  ["cache","execution","usage.cacheRead / total","usage.input / total",
    "assert.equal(m.cacheRate({input:10,cacheRead:80,cacheWrite:10}),0.8)"],
  ["pricing","execution","cost.output > 0","cost.output >= 0",
    "assert.equal(m.hasPrice({input:1,output:0,cacheRead:0,cacheWrite:0}),false)"],
  ["history","active-branch","return branch.reverse()","return branch",
    'assert.equal(m.activeBranch([{id:"a"},{id:"b",parentId:"a"}],"b")[0].id,"a")'],
  ["models","model-scope",'rawPattern.trim().replace(THINKING_SUFFIX_RE, "")','rawPattern.trim()',
    'assert.equal(m.stripThinkingSuffix(" a:high "),"a")'],
  ["images","generated-images","png|jpg|webp","png|jpg",
    'assert.ok(m.isGeneratedImagePath(".pi-studio-images/01234567-0123-0123-0123-0123456789ab.webp"))'],
  ["layout","local-review","390, 768, 1366, 1920","390, 1366, 1920",
    "assert.ok(m.REVIEW_WIDTHS.includes(768))"]
];
