/** Hover tooltip view-model and Markdown normalization contract tests. */
import assert from 'node:assert/strict'
import { buildNavigationNodes } from '../src/client/keys.ts'
import { buildPianoItems } from '../src/client/navigation-model.ts'
import { projectRailSlots } from '../src/client/rail-slots.ts'
import { buildTooltipModel, normalizePreviewText } from '../src/client/tooltip.ts'

const location = turn => ({ kind: 'step', turn: { turn, data: new Map() }, step: { step: 0 } })
const zhTurn = turn => `第 ${turn} 轮`
const enTurn = turn => `Turn ${turn}`
const twTurn = turn => `第 ${turn} 輪`

const slotFor = (item, items = [item], start = 0, end = items.length) => ({
  item, sourceIndex: start, displayIndex: 0, start, end,
})

let passed = 0
const test = (name, run) => { run(); passed++; console.log(`ok ${passed} - ${name}`) }

test('single-line and long single-paragraph input/output/final never duplicate or lose middle text', () => {
  const longPara = '第一句说明当前遇到的问题，' + '中间有一段非常详细的背景上下文用来验证长单段文本绝对不会在标题和正文之间丢失，'.repeat(3) + '最后给出具体期待结果。'
  for (const kind of ['input', 'output', 'final']) {
    const item = {
      key: `k-${kind}`, turn: 3, role: kind === 'input' ? 'user' : 'assistant', kind,
      title: longPara.slice(0, 140), preview: longPara, anchorKey: 'a1',
    }
    const model = buildTooltipModel(slotFor(item), [item], 'zh', zhTurn)
    assert.equal(model.kind, kind)
    assert.equal(model.unloaded, false)
    assert.equal(model.turnLabel, '第 3 轮')
    assert.equal(model.statusLabel, '')
    assert.equal(model.hint, '')
    assert.equal(model.heading, '', `${kind} plain paragraph must not split heading`)
    assert.equal(model.bodyVariant, 'prose')
    assert.equal(model.body, longPara, `${kind} must preserve entire paragraph without duplication or loss`)
  }
})

test('multi-paragraph prose without explicit Markdown heading stays a unified prose block', () => {
  const text = '问题一：滚动卡顿\n问题二：悬停卡片高度抖动\n补充：复现频率较高'
  const item = { key: 'u1', turn: 1, role: 'user', kind: 'input', title: '问题一：滚动卡顿', preview: text, anchorKey: 'u1' }
  const model = buildTooltipModel(slotFor(item), [item], 'zh', zhTurn)
  assert.equal(model.heading, '')
  assert.equal(model.bodyVariant, 'prose')
  assert.equal(model.body, text)
})

test('explicit Markdown heading splits cleanly into heading and body with zero duplication', () => {
  const raw = '### 修复方案总结\n已完成 **tooltip.ts** 抽离并移除重复标题。\n第二行说明。'
  const item = { key: 'f1', turn: 5, role: 'assistant', kind: 'final', title: '修复方案总结', preview: raw, anchorKey: 'f1' }
  const model = buildTooltipModel(slotFor(item), [item], 'zh', zhTurn)
  assert.equal(model.roleLabel, 'AI · 最终结果')
  assert.equal(model.heading, '修复方案总结')
  assert.equal(model.bodyVariant, 'secondary')
  assert.equal(model.body, '已完成 tooltip.ts 抽离并移除重复标题。\n第二行说明。')
  assert.ok(!model.body.includes('修复方案总结'))

  const csharp = { key: 'f1b', turn: 5, role: 'assistant', kind: 'final', title: 'Learn C#', preview: '## Learn C#\n类型安全说明。', anchorKey: 'f1b' }
  const mCsharp = buildTooltipModel(slotFor(csharp), [csharp], 'zh', zhTurn)
  assert.equal(mCsharp.heading, 'Learn C#')
  assert.equal(mCsharp.body, '类型安全说明。')

  const closed = { key: 'f1c', turn: 5, role: 'assistant', kind: 'final', title: 'F# 笔记', preview: '## F# 笔记 ##\n正文内容。', anchorKey: 'f1c' }
  const mClosed = buildTooltipModel(slotFor(closed), [closed], 'zh', zhTurn)
  assert.equal(mClosed.heading, 'F# 笔记')
  assert.equal(mClosed.body, '正文内容。')
})

test('heading-only message without subsequent body does not emit an empty split', () => {
  const item = { key: 'f2', turn: 2, role: 'assistant', kind: 'final', title: '结论', preview: '## 结论', anchorKey: 'f2' }
  const model = buildTooltipModel(slotFor(item), [item], 'zh', zhTurn)
  assert.equal(model.heading, '')
  assert.equal(model.bodyVariant, 'prose')
  assert.equal(model.body, '结论')
})

test('history turn handles prompt+response, empty prompt, and empty unloaded fallback without repeating turn label', () => {
  const both = { key: 'turn:1', turn: 1, role: 'turn', title: '**查原因**', preview: '已定位到 `strip.ts`', hasPrompt: true, anchorKey: null }
  const mBoth = buildTooltipModel(slotFor(both), [both], 'zh', zhTurn)
  assert.equal(mBoth.kind, 'turn')
  assert.equal(mBoth.unloaded, true)
  assert.equal(mBoth.statusLabel, '未加载')
  assert.equal(mBoth.heading, '查原因')
  assert.equal(mBoth.body, '↳ 已定位到 strip.ts')
  assert.equal(mBoth.bodyVariant, 'secondary')
  assert.equal(mBoth.hint, '点击加载并跳转')

  const emptyPrompt = { key: 'turn:2', turn: 2, role: 'turn', title: '第 2 轮', preview: '这是历史回复', hasPrompt: false, anchorKey: null }
  const mEmptyPrompt = buildTooltipModel(slotFor(emptyPrompt), [emptyPrompt], 'zh', zhTurn)
  assert.equal(mEmptyPrompt.turnLabel, '第 2 轮')
  assert.equal(mEmptyPrompt.heading, '')
  assert.equal(mEmptyPrompt.bodyVariant, 'prose')
  assert.equal(mEmptyPrompt.body, '↳ 这是历史回复')
  assert.ok(!mEmptyPrompt.heading.includes('第 2 轮'))

  const bareUnloaded = { key: 'turn:3', turn: 3, role: 'turn', title: 'Turn 3', preview: '', hasPrompt: false, anchorKey: null }
  const mBare = buildTooltipModel(slotFor(bareUnloaded), [bareUnloaded], 'en', enTurn)
  assert.equal(mBare.heading, '')
  assert.equal(mBare.statusLabel, 'Unloaded')
  assert.equal(mBare.body, 'History content not loaded yet')
  assert.equal(mBare.hint, 'Click to load and jump')

  const loadedTurn = { key: 'turn:4', turn: 4, role: 'turn', title: 'Loaded prompt', preview: '', hasPrompt: true, anchorKey: 'u4' }
  const mLoaded = buildTooltipModel(slotFor(loadedTurn), [loadedTurn], 'en', enTurn)
  assert.equal(mLoaded.unloaded, false)
  assert.equal(mLoaded.statusLabel, '')
  assert.equal(mLoaded.hint, '')
  assert.equal(mLoaded.body, 'Loaded prompt')
})

test('question and answer surface header, avoid repetition, and support fallback items', () => {
  const askNode = {
    key: 'tool:c1', kind: 'tool-call', visibility: 'visible', location: location(4),
    data: { root: {
      kind: 'tool-result', callId: 'c1',
      call: {
        name: 'ask_user_question',
        argsRaw: JSON.stringify({
          questions: [{
            id: 'q1',
            header: '宽度方案',
            question: '希望保留哪种卡片宽度？',
            options: [{ label: '保持 560px' }, { label: '收紧到 440px' }],
          }],
        }),
      },
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'q1', selected: ['保持 560px'] }] }) }],
      subCalls: [],
    } },
  }
  const descriptors = buildNavigationNodes([askNode])
  const items = buildPianoItems([{ turn: 4, prompt: '', response: '', anchor: { kind: 'loaded', key: 'call:c1' } }], descriptors, zhTurn)
  assert.equal(items.length, 2)

  const qModel = buildTooltipModel(slotFor(items[0], items, 0, 1), items, 'zh', zhTurn)
  assert.equal(qModel.roleLabel, 'AI · 提问 · 宽度方案')
  assert.equal(qModel.statusLabel, '已回答')
  assert.equal(qModel.heading, '希望保留哪种卡片宽度？')
  assert.equal(qModel.bodyVariant, 'options')
  assert.equal(qModel.body, '选项：保持 560px · 收紧到 440px')
  assert.ok(!qModel.body.includes(qModel.heading))

  const aModel = buildTooltipModel(slotFor(items[1], items, 1, 2), items, 'zh', zhTurn)
  assert.equal(aModel.roleLabel, '用户 · 回答 · 宽度方案')
  assert.equal(aModel.statusLabel, '已回答')
  assert.equal(aModel.heading, '保持 560px')
  assert.equal(aModel.bodyVariant, 'secondary')
  assert.equal(aModel.body, '回复：希望保留哪种卡片宽度？')
  assert.ok(!aModel.body.includes('保持 560px'))

  const noOptionQ = {
    key: 'q2', turn: 4, role: 'assistant', kind: 'question', interactionState: 'pending',
    title: '请补充目标分支', preview: '请补充目标分支', questionPrompt: '请补充目标分支', anchorKey: 'call:c2',
  }
  const mNoOpt = buildTooltipModel(slotFor(noOptionQ), [noOptionQ], 'zh-TW', twTurn)
  assert.equal(mNoOpt.statusLabel, '等待你回答')
  assert.equal(mNoOpt.heading, '')
  assert.equal(mNoOpt.bodyVariant, 'prose')
  assert.equal(mNoOpt.body, '请补充目标分支')
})

test('collapsed process group summarizes first 2-3 segments and remaining count', () => {
  const makeItems = n => Array.from({ length: n }, (_, i) => ({
    key: `seg:${i}`, turn: 6, role: 'assistant', kind: 'output',
    title: `Step ${i + 1}`, preview: `**Step ${i + 1}**: inspect module ${i + 1}`, anchorKey: `a${i}`,
  }))

  const two = makeItems(2)
  const slot2 = projectRailSlots(two, -1, new Set(), new Set())[0]
  const m2 = buildTooltipModel(slot2, two, 'en', enTurn)
  assert.equal(m2.roleLabel, 'AI · Process output')
  assert.equal(m2.statusLabel, '2 segments')
  assert.equal(m2.bodyVariant, 'list')
  assert.equal(m2.body, '1. Step 1: inspect module 1\n2. Step 2: inspect module 2')
  assert.equal(m2.hint, 'Click to expand and jump to first')

  const seven = makeItems(7)
  const slot7 = projectRailSlots(seven, -1, new Set(), new Set())[0]
  const m7 = buildTooltipModel(slot7, seven, 'zh', zhTurn)
  assert.equal(m7.statusLabel, '7 段')
  assert.equal(m7.body, '1. Step 1: inspect module 1\n2. Step 2: inspect module 2\n3. Step 3: inspect module 3\n… 其余 4 段')
  assert.equal(m7.hint, '点击展开并定位首条')

  const m7tw = buildTooltipModel(slot7, seven, 'zh-TW', twTurn)
  assert.ok(m7tw.body.endsWith('… 其餘 4 段'))
})

test('normalizePreviewText cleans real DSH Markdown noise and preserves intentional user prefixes and angle brackets', () => {
  const raw = [
    '/work-machine-bridge 【方案确认】 @src/client/tooltip.ts',
    '保留 <system> 与 <SKILL> 字面内容',
    '',
    '',
    '---',
    '| 列A | 列B |',
    '| --- | --- |',
    '| 值1 | 值2 |',
    '查看 [文档说明](https://example.com/very/long/path?a=1&b=2) 和 **粗体** 与 __下划线__ 以及 `inline()`',
    '![示意图](https://example.com/a.png)',
    '```ts',
    'const x = a || b',
    '```',
    '> 引用内容',
    '[image]',
    '[file]',
  ].join('\r\n')

  const zh = normalizePreviewText(raw, 'zh')
  assert.equal(zh, [
    '/work-machine-bridge 【方案确认】 @src/client/tooltip.ts',
    '保留 <system> 与 <SKILL> 字面内容',
    '列A · 列B',
    '值1 · 值2',
    '查看 文档说明 和 粗体 与 下划线 以及 inline()',
    '示意图',
    '[代码: ts]',
    'const x = a || b',
    '引用内容',
    '[图片]',
    '[文件]',
  ].join('\n'))

  const en = normalizePreviewText('```py\nprint(1)\n```\n[image]\n[file]', 'en')
  assert.equal(en, '[code: py]\nprint(1)\n[image]\n[file]')

  const tw = normalizePreviewText('```\nraw\n```\n[image]\n[file]', 'zh-TW')
  assert.equal(tw, '[程式碼]\nraw\n[圖片]\n[檔案]')

  // Logical OR in prose must not be misclassified as a Markdown table.
  assert.equal(normalizePreviewText('cond1 || cond2 || cond3', 'en'), 'cond1 || cond2 || cond3')
  // Plain text never injects HTML markup transformations.
  assert.equal(normalizePreviewText('<img src=x onerror=alert(1)>', 'en'), '<img src=x onerror=alert(1)>')
})

console.log(`${passed} tooltip contract tests passed`)
