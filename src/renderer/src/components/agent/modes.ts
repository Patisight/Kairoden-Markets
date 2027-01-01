import type { Component } from 'vue'
import { Crown, FlaskConical, MessagesSquare } from 'lucide-vue-next'
import type { AgentMode } from '../../types/cognitive'

export interface AgentModeMeta {
  id: AgentMode
  label: string
  short: string
  badge?: string
  tone: 'accent' | 'info' | 'ok'
  icon: Component
  tagline: string
  desc: string
  prompts: { title: string; prompt: string }[]
}

export const AGENT_MODES: AgentModeMeta[] = [
  {
    id: 'autonomous',
    label: '自主决策',
    short: '自主',
    tone: 'accent',
    icon: Crown,
    tagline: '模拟盘独立决策',
    desc: 'Kairoden自主研究、记录记忆并可独立交易',
    prompts: [
      {
        title: '深研持仓主线',
        prompt: '请对我当前持仓中权重最大的标的做一次深度复盘：先读认知论点与历史病例，再按五步法核对赛道 Beta、企业 Alpha、估值尺与证伪边界；给出维持/加仓/减仓的明确结论与触发条件。'
      },
      {
        title: '复盘组合与纪律',
        prompt: '请阅读我的组合、成交流水与最近日记，指出 3 个最值得修正的纪律问题，并挂上可验证的到期预判与证伪条件。'
      },
      {
        title: '寻找一条新线索',
        prompt: '请从最近 A 级信号与研究中找一条与持仓相关、但尚未被充分定价的线索；必须给出反例、证据来源与证伪条件，并在值得时更新认知论点。'
      },
      {
        title: '写今日节律日记',
        prompt: '请按自主节律盘点组合、记忆与资讯，结算到期预判，写一篇今日复盘日记并安排下一次唤醒。'
      }
    ]
  },
  {
    id: 'mentor',
    label: '观点思辨',
    short: '思辨',
    tone: 'info',
    icon: MessagesSquare,
    tagline: '人机理念交锋',
    desc: '与Kairoden交流投资理念与分歧，供其独立吸收演化',
    prompts: [
      {
        title: '质疑我的持仓逻辑',
        prompt: '我想挑战你对当前核心持仓的判断。请先独立查证最新事实，再明确回答：你赞同、部分吸收还是反驳？必须列出反方数据与证伪边界。'
      },
      {
        title: '挑战你的既有判断',
        prompt: '请挑一条你最近记录的认知论点，用反向证伪视角自我检验：如果它错了，最可能错在哪？给出三条独立反证路径。'
      },
      {
        title: '碰撞一条产业洞察',
        prompt: '我有一条关于行业景气的逆向观察，请用产业链数据与同业对照检验它；有价值的碰撞请暂存为思辨记录，供后续决定是否采纳。'
      },
      {
        title: '复述你最近一次认错',
        prompt: '请检索最近的实盘病例与预测记分卡，复述你最近一次判断失误：当时依据什么、错在哪、规则该如何演化。'
      }
    ]
  },
  {
    id: 'aide',
    label: '独立研参',
    short: '研参',
    badge: '隔离只读',
    tone: 'ok',
    icon: FlaskConical,
    tagline: '隔离投研助手',
    desc: '隔离模式下的客观投研助手，不改写Kairoden核心记忆与实盘',
    prompts: [
      {
        title: '起草公司深度研究',
        prompt: '请以独立研参身份为指定公司起草一份机构级深度研究：主营结构、财务质量、行业格局、催化剂与风险清单，附来源与数据日期。'
      },
      {
        title: '同行财务对比',
        prompt: '请对比两家同行业公司的 ROE、毛利率、经营现金流、负债与估值，做一张要点表并说明口径与数据缺口。'
      },
      {
        title: '为持仓起草投委会纪要',
        prompt: '请帮我起草一份面向投委会的持仓申言：核心逻辑、关键证据、估值区间、主要反方与退出条件。仅输出研究草稿，不改写核心记忆与实盘。'
      },
      {
        title: '梳理公告与催化剂日历',
        prompt: '请梳理目标公司未来 90 天的公告、财报、解禁与行业事件日历，标注哪些会实质影响基本面假设。'
      }
    ]
  }
]

export function isAgentMode(value: unknown): value is AgentMode {
  return value === 'autonomous' || value === 'mentor' || value === 'aide'
}

export function modeMeta(mode?: string | null): AgentModeMeta {
  return AGENT_MODES.find((m) => m.id === mode) || AGENT_MODES[0]
}
