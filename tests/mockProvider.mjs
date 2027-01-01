import http from 'node:http'

const port = Number(process.env.MOCK_PORT || 9100)

function sse(res, payloads) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
  for (const p of payloads) res.write(`data: ${JSON.stringify(p)}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    let body = {}
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      res.writeHead(400).end()
      return
    }
    const messages = body.messages || []
    const users = messages.filter((m) => m.role === 'user')
    const lastUser = String(users[users.length - 1]?.content || '')
    const hasToolResult = messages.some((m) => m.role === 'tool')
    if (lastUser.includes('DELETE_TEST') && !hasToolResult) {
      sse(res, [
        {
          choices: [
            {
              delta: {
                role: 'assistant',
                content: '这个动作需要先走审批。',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_delete',
                    type: 'function',
                    function: { name: 'memory_delete', arguments: '{"path":"insights/delete-ui-test.md","reason":"UI approval test"}' }
                  }
                ]
              }
            }
          ]
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
      ])
      return
    }
    if (lastUser.includes('TOOL') && !hasToolResult) {
      sse(res, [
        {
          choices: [
            {
              delta: {
                role: 'assistant',
                content: '我先取一下最新行情。',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_quote',
                    type: 'function',
                    function: { name: 'get_quote', arguments: '{"codes":["sh603893"]}' }
                  }
                ]
              }
            }
          ]
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 42, completion_tokens: 18 } }
      ])
      return
    }
    const text = hasToolResult
      ? '行情已取回。**示例芯片（sh603893）** 的现价来自本地行情服务。请注意：数据时间与来源以工具结果为准；这里只做展示，不构成投资建议。\n\n- 关键证据：工具返回的价格与涨跌幅\n- 证伪条件：若行情源时间滞后，则本次判断无效'
      : '你好，我是Kairoden（测试模型）。可以用工具查行情、读持仓、检索研究或记忆。'
    sse(res, [
      { choices: [{ delta: { role: 'assistant', content: text } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 88, completion_tokens: 64 } }
    ])
  })
})

server.listen(port, '127.0.0.1', () => {
  console.log(`mock provider on http://127.0.0.1:${port}/v1`)
})
