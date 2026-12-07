import {
  Archive,
  ArrowDownUp,
  Ban,
  Bell,
  Bookmark,
  Bot,
  Box,
  Calendar,
  Camera,
  Check,
  ClipboardCopy,
  Clock,
  Cloud,
  Code,
  Copy,
  Database,
  Download,
  EyeOff,
  File,
  FileArchive,
  FileCode,
  FileText,
  Files,
  Film,
  Filter,
  Flag,
  Folder,
  FolderInput,
  FolderTree,
  Globe,
  Hash,
  Heart,
  Image,
  Images,
  Layers,
  Link,
  List,
  Lock,
  type LucideIcon,
  Mail,
  MessageSquare,
  Monitor,
  Music,
  Palette,
  Pen,
  Puzzle,
  Scan,
  Search,
  Send,
  Share,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Tag,
  Tags,
  Timer,
  Trash,
  Type,
  Upload,
  Wand,
  Webhook,
  Workflow,
  Zap,
} from 'lucide-react'

import type { PluginIcon as PluginIconName } from '@/lib/plugins/icons'
import { cn } from '@/lib/utils'

const ICONS: Record<PluginIconName, LucideIcon> = {
  puzzle: Puzzle,
  folder: Folder,
  'folder-input': FolderInput,
  'folder-tree': FolderTree,
  tag: Tag,
  tags: Tags,
  image: Image,
  images: Images,
  camera: Camera,
  film: Film,
  music: Music,
  file: File,
  'file-text': FileText,
  'file-code': FileCode,
  'file-archive': FileArchive,
  files: Files,
  shield: Shield,
  'shield-check': ShieldCheck,
  'shield-alert': ShieldAlert,
  ban: Ban,
  lock: Lock,
  'eye-off': EyeOff,
  clock: Clock,
  timer: Timer,
  calendar: Calendar,
  trash: Trash,
  send: Send,
  share: Share,
  link: Link,
  globe: Globe,
  bell: Bell,
  'message-square': MessageSquare,
  mail: Mail,
  webhook: Webhook,
  'clipboard-copy': ClipboardCopy,
  copy: Copy,
  sparkles: Sparkles,
  wand: Wand,
  zap: Zap,
  bot: Bot,
  scan: Scan,
  search: Search,
  filter: Filter,
  sort: ArrowDownUp,
  archive: Archive,
  box: Box,
  database: Database,
  cloud: Cloud,
  upload: Upload,
  download: Download,
  hash: Hash,
  type: Type,
  pen: Pen,
  palette: Palette,
  star: Star,
  heart: Heart,
  flag: Flag,
  bookmark: Bookmark,
  check: Check,
  list: List,
  layers: Layers,
  workflow: Workflow,
  monitor: Monitor,
  code: Code,
}

/** The icon a plugin names, bare, for a menu item; a puzzle piece when it names none. */
export function PluginMenuIcon({ name }: { name: string | null | undefined }) {
  const Icon = ICONS[name as PluginIconName] ?? Puzzle
  return <Icon aria-hidden="true" />
}

/** The icon a plugin names in its `icon` field, on a tile; a puzzle piece when it names none. */
export function PluginIcon({
  name,
  size = 'md',
  className,
}: {
  name: string | null | undefined
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  const Icon = ICONS[name as PluginIconName] ?? Puzzle
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/50 text-foreground',
        size === 'sm' && 'h-8 w-8 [&_svg]:h-4 [&_svg]:w-4',
        size === 'md' && 'h-9 w-9 [&_svg]:h-[18px] [&_svg]:w-[18px]',
        size === 'lg' && 'h-12 w-12 rounded-xl [&_svg]:h-6 [&_svg]:w-6',
        className
      )}
    >
      <Icon />
    </span>
  )
}
