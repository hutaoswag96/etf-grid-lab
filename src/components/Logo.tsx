/** ETF Grid Lab 品牌图标：实验室烧瓶 + 网格虚线 + 上扬波段折线 */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="ETF Grid Lab"
      style={{ flexShrink: 0, display: 'block' }}
    >
      <rect width="36" height="36" rx="9" fill="#2563EB" fillOpacity="0.12" />
      <line x1="14" y1="7" x2="22" y2="7" stroke="#2563EB" strokeWidth="2" strokeLinecap="round" />
      <path
        d="M15.5 7V13.5L9.2 24.5C8.5 25.8 9.4 27.5 11 27.5H25C26.6 27.5 27.5 25.8 26.8 24.5L20.5 13.5V7"
        stroke="#2563EB"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <line x1="12" y1="19.5" x2="24" y2="19.5" stroke="#94A3B8" strokeWidth="1.2" strokeDasharray="2 2" />
      <line x1="10.5" y1="23.5" x2="25.5" y2="23.5" stroke="#94A3B8" strokeWidth="1.2" strokeDasharray="2 2" />
      <path
        d="M12 24.5L15.5 20L18.5 22.5L23.5 17"
        stroke="#10B981"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="15.5" cy="20" r="1.5" fill="#10B981" />
      <circle cx="23.5" cy="17" r="1.5" fill="#10B981" />
    </svg>
  )
}
