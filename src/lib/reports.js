export const REPORT_TYPES = Object.freeze({
  camera_offline: 'Camera offline report',
  zone_entry: 'Zone entry report',
  line_crossing: 'Line crossing report',
  traffic_queue: 'Traffic queue report',
  equipment_alarm: 'Equipment alarm report',
})
export const INTEGRATION_KINDS = Object.freeze({
  vms: 'Video management system',
  traffic: 'Traffic control system',
  access_control: 'Access-control system',
  operations: 'Operational system',
})
export const REVIEW_STATES = Object.freeze({
  new: 'Awaiting review',
  acknowledged: 'Acknowledged',
  dismissed: 'Dismissed',
})
