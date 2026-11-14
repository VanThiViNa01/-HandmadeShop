const icons = {
  dashboard: (
    <>
      <path d="M4 5.5C4 4.67 4.67 4 5.5 4h4C10.33 4 11 4.67 11 5.5v4c0 .83-.67 1.5-1.5 1.5h-4C4.67 11 4 10.33 4 9.5v-4Z" />
      <path d="M13 5.5c0-.83.67-1.5 1.5-1.5h4c.83 0 1.5.67 1.5 1.5v2c0 .83-.67 1.5-1.5 1.5h-4C13.67 9 13 8.33 13 7.5v-2Z" />
      <path d="M13 13.5c0-.83.67-1.5 1.5-1.5h4c.83 0 1.5.67 1.5 1.5v5c0 .83-.67 1.5-1.5 1.5h-4c-.83 0-1.5-.67-1.5-1.5v-5Z" />
      <path d="M4 15.5c0-.83.67-1.5 1.5-1.5h4c.83 0 1.5.67 1.5 1.5v3c0 .83-.67 1.5-1.5 1.5h-4C4.67 20 4 19.33 4 18.5v-3Z" />
    </>
  ),
  package: (
    <>
      <path d="m4.5 8 7.5 4 7.5-4" />
      <path d="m12 21 7.5-4V8L12 4 4.5 8v9L12 21Z" />
      <path d="M8.2 6 16 10.2" />
    </>
  ),
  grid: (
    <>
      <path d="M4 4h6v6H4V4Z" />
      <path d="M14 4h6v6h-6V4Z" />
      <path d="M4 14h6v6H4v-6Z" />
      <path d="M14 14h6v6h-6v-6Z" />
    </>
  ),
  bag: (
    <>
      <path d="M6 8h12l-1 12H7L6 8Z" />
      <path d="M9 8V6a3 3 0 0 1 6 0v2" />
    </>
  ),
  tag: (
    <>
      <path d="M20.5 13 13 20.5 3.5 11V3.5H11L20.5 13Z" />
      <circle cx="7.5" cy="7.5" r="1" />
    </>
  ),
  file: (
    <>
      <path d="M7 3h7l4 4v14H7V3Z" />
      <path d="M14 3v5h5" />
      <path d="M9.5 13h5" />
      <path d="M9.5 17h5" />
    </>
  ),
  users: (
    <>
      <path d="M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z" />
      <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
      <path d="M17 10.5a3 3 0 1 0 0-6" />
      <path d="M17 14.5a4.8 4.8 0 0 1 3.5 4.6" />
    </>
  ),
  sparkles: (
    <>
      <path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" />
      <path d="m19 15 .9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z" />
    </>
  ),
  store: (
    <>
      <path d="M5 10h14l-1-5H6l-1 5Z" />
      <path d="M7 10v10h10V10" />
      <path d="M9 20v-6h6v6" />
      <path d="M4 10c.5 1.2 2.5 1.2 3 0 .5 1.2 2.5 1.2 3 0 .5 1.2 2.5 1.2 3 0 .5 1.2 2.5 1.2 3 0 .5 1.2 2.5 1.2 3 0" />
    </>
  ),
  logout: (
    <>
      <path d="M10 5H5v14h5" />
      <path d="M14 16l4-4-4-4" />
      <path d="M18 12H9" />
    </>
  ),
}

function AdminIcon({ name }) {
  return (
    <svg
      aria-hidden="true"
      className="admin-icon"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      {icons[name] || icons.dashboard}
    </svg>
  )
}

export default AdminIcon
