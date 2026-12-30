import {
  BookOpen,
  Lightbulb,
  CheckSquare,
  FolderOpen,
  Network,
  NotebookTabs,
  Activity,
  Settings2,
} from './Icons'

export const coreGroups = {
  Brand: [
    ['home', 'Explore', Network],
    ['brain', 'Book', BookOpen],
    ['learning', 'Learning', Lightbulb],
    ['files', 'Files', FolderOpen],
    ['playbooks', 'Playbooks', NotebookTabs],
  ],
  Collaboration: [
    ['reviews', 'Reviews', CheckSquare],
    ['activity', 'Activity', Activity],
  ],
} as const

export const menu = [
  ...coreGroups.Brand,
  ...coreGroups.Collaboration,
  ['settings', 'Settings', Settings2],
] as const

export const runsPage = 'activity/runs'

export function pageTitle(page: string) {
  if (page === runsPage) return 'Agent runs'
  if (page === 'swipe') return 'Swipe reviews'
  return menu.find(([name]) => name === page)?.[1] ?? 'Brand brain'
}

export function navigationGroup(page: string) {
  return Object.entries(coreGroups).find(([, items]) => items.some(([key]) => key === page))?.[0]
}
