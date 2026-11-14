export interface NavItem {
  id: string;
  path: string;
  label: string;
  icon: string;
  ready: boolean;
}
export interface NavGroup {
  group: string;
  items: NavItem[];
  collapsed?: boolean;   // starts folded (e.g. Advanced); the user's choice is remembered
}
