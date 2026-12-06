// Real Anthropicons-Variable glyphs bundled in apps/web/src/assets/fonts/Anthropicons-Variable.woff2.
// Only used when the «نوا» look is active.

export function AnthroIcon({ code, className = "", size = 18 }) {
  return (
    <span
      className={`g-anthro-icon shrink-0 ${className}`}
      style={{ fontSize: size, width: size, height: size }}
      aria-hidden="true"
    >
      {code}
    </span>
  );
}

const make = (code, defaultSize = 18) =>
  function NovaGlyph({ className = "", size = defaultSize }) {
    return <AnthroIcon code={code} className={className} size={size} />;
  };

export function NovaSidebarIcon({ className = "", size = 18 }) {
  return <AnthroIcon code={"\ue0dd"} className={`rtl-mirror ${className}`} size={size} />;
}
export const NovaNewIcon = make("\ue001", 17);
export const NovaSearchIcon = make("\ue0d3", 17);
export const NovaFilterIcon = make("\ue070", 17);
export const NovaSendIcon = make("\ue013", 16);
export const NovaCloseIcon = make("\ue10f", 18);
export const NovaMoreIcon = make("\ue061", 16);
export const NovaChevronDown = make("\ue027", 14);
export const NovaChevronLeft = make("\ue029", 15);
export const NovaChevronRight = make("\ue02a", 15);
export const NovaPencilIcon = make("\ue064", 15);
export const NovaPinIcon = make("\ue0bd", 15);
export const NovaPinOffIcon = make("\ue0bf", 15);
export const NovaArchiveIcon = make("\ue008", 15);
export const NovaTrashIcon = make("\ue101", 15);
export const NovaCheckIcon = make("\ue03b", 15);
export const NovaSunIcon = make("\ue0ee", 15);
export const NovaMoonIcon = make("\ue0b0", 15);
export const NovaSettingsIcon = make("\ue0f1", 16);
export const NovaLogoutIcon = make("\ue0a4", 16);
export const NovaUserIcon = make("\ue104", 16);
export const NovaInfoIcon = make("\ue08f", 16);
export const NovaHelpIcon = make("\ue088", 16);
export const NovaFolderPlusIcon = make("\ue074", 15);
export const NovaShareIcon = make("\ue0d9", 16);
export const NovaListChecksIcon = make("\ue040", 16);
export const NovaMessageIcon = make("\ue031", 16);

// Exact Anthropicons mapping for Settings modal navigation icons (by PAGE_ICONS key)
export const NOVA_SETTINGS_GLYPHS = {
  palette: "\ue0b8",
  shield: "\ue104",
  cpu: "\ue058",
  bot: "\ue054",
  plug: "\ue0c5",
  store: "\ue100",
  activity: "\ue030",
  chart: "\ue02f",
  bell: "\ue0b4",
  sliders: "\ue0f1",
  code: "\ue048",
  users: "\ue0f2",
  folder: "\ue072",
  clock: "\ue043",
  terminal: "\ue04f",
};

export const NovaCopyIcon = make("\ue056", 15);
export const NovaGitBranchIcon = make("\ue07a", 15);

// Exact Anthropicons mapping for Sidebar navigation sections (built-in & module sections)
export const NOVA_SECTION_GLYPHS = {
  telegram: "\ue031",
  jobs: "\ue043",
  incidents: "\ue0b4",
  peers: "\ue0f2",
  workbench: "\ue04f",
  fanoos: "\ue0c9",
  tickets: "\ue100",
  ticketing: "\ue100",
  store: "\ue100",
  market: "\ue100",
  more: "\ue061",
};
