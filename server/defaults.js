// Starter screens. Layouts use a 12 x 12 grid: x, y, w, h are grid cells.
// facility/station "tv" means "use the filter set on the TV that shows it",
// so one screen works for every facility.

function defaultScreens() {
  return [
    {
      id: 'scr_schedule',
      name: 'Facility Job Schedule',
      orientation: 'landscape',
      widgets: [
        { id: 'w1', type: 'header', x: 0, y: 0, w: 9, h: 1, config: { title: 'Job Schedule', facility: 'tv' } },
        { id: 'w2', type: 'clock', x: 9, y: 0, w: 3, h: 1, config: {} },
        { id: 'w3', type: 'kpis', x: 0, y: 1, w: 12, h: 2, config: { facility: 'tv', tiles: ['wip', 'dueToday', 'pastDue', 'rush'] } },
        { id: 'w4', type: 'jobSchedule', x: 0, y: 3, w: 12, h: 8, config: { title: 'Open jobs by due date', facility: 'tv', station: 'all', maxRows: 12, pageSeconds: 15 } },
        { id: 'w5', type: 'ticker', x: 0, y: 11, w: 12, h: 1, config: { text: 'Safety first: keep aisles clear and wear PPE in all production areas.' } },
      ],
    },
    {
      id: 'scr_pastdue',
      name: 'Past Due Board',
      orientation: 'landscape',
      widgets: [
        { id: 'w1', type: 'header', x: 0, y: 0, w: 9, h: 1, config: { title: 'Past Due', facility: 'tv' } },
        { id: 'w2', type: 'clock', x: 9, y: 0, w: 3, h: 1, config: {} },
        { id: 'w3', type: 'pastDue', x: 0, y: 1, w: 12, h: 11, config: { title: 'Past due, most overdue first', facility: 'tv', maxRows: 14, pageSeconds: 15 } },
      ],
    },
    {
      id: 'scr_station',
      name: 'Station Queue',
      orientation: 'landscape',
      widgets: [
        { id: 'w1', type: 'header', x: 0, y: 0, w: 9, h: 1, config: { title: 'Station Queue', facility: 'tv', showStation: true } },
        { id: 'w2', type: 'clock', x: 9, y: 0, w: 3, h: 1, config: {} },
        { id: 'w3', type: 'stationQueue', x: 0, y: 1, w: 8, h: 11, config: { title: 'Next up', facility: 'tv', station: 'tv', maxRows: 12, pageSeconds: 15 } },
        { id: 'w4', type: 'kpis', x: 8, y: 1, w: 4, h: 6, config: { facility: 'tv', station: 'tv', tiles: ['wip', 'dueToday', 'pastDue', 'rush'], vertical: true } },
        { id: 'w5', type: 'text', x: 8, y: 7, w: 4, h: 5, config: { title: 'Notes', text: 'Check the work order and drawing before starting each job.' } },
      ],
    },
    {
      id: 'scr_announce',
      name: 'Announcements & Safety',
      orientation: 'landscape',
      widgets: [
        { id: 'w1', type: 'text', x: 0, y: 0, w: 12, h: 10, config: { title: '', text: 'Welcome to Production', big: true } },
        { id: 'w2', type: 'clock', x: 0, y: 10, w: 4, h: 2, config: {} },
        { id: 'w3', type: 'ticker', x: 4, y: 10, w: 8, h: 2, config: { text: 'Report any near-miss to your supervisor today.' } },
      ],
    },
  ];
}

module.exports = { defaultScreens };
