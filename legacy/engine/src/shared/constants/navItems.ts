export interface NavItem {
  key: string;
  label: string;
  href: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', href: '/dashboard' },
  { key: 'scanner', label: 'Market Scanner', href: '/scanner' },
  { key: 'portfolio', label: 'Portfolio', href: '/portfolio' },
  { key: 'opportunities', label: 'Opportunities', href: '/opportunities' },
  { key: 'positions', label: 'Positions', href: '/positions' },
  { key: 'trades', label: 'Trade History', href: '/trades' },
  { key: 'settings', label: 'Settings', href: '/settings' },
  { key: 'risk-settings', label: 'Risk Status', href: '/settings/risk' },
  { key: 'bot-controls', label: 'Bot Controls', href: '/bot' },
  { key: 'audit-logs', label: 'Audit Logs', href: '/audit-logs' },
  { key: 'system-events', label: 'System Events', href: '/system-events' },
  { key: 'exchange-health', label: 'Exchange Health', href: '/exchange-health' },
];
