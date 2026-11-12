/** Mirror of the `permissions` table, used to render the role builder and nav. The database is the source of truth. */
export type Perm = string
export const NAV: { label: string; href: string; perm: Perm; group: string }[] = [
  { group: 'Workspace', label: 'Dashboard', href: '', perm: 'dashboard.view' },
  { group: 'Workspace', label: 'Notifications', href: '/notifications', perm: '' },
  { group: 'Masters', label: 'Doctors', href: '/doctors', perm: 'doctors.view' },
  { group: 'Masters', label: 'Pharmacies', href: '/pharmacies', perm: 'pharmacies.view' },
  { group: 'Masters', label: 'Bulk import', href: '/import', perm: 'pharmacies.manage' },
  { group: 'Masters', label: 'Distributors', href: '/distributors', perm: 'distributors.view' },
  { group: 'Commercial', label: 'Commitments', href: '/commitments', perm: 'commitments.view' },
  { group: 'Commercial', label: 'Advances', href: '/advances', perm: 'advances.view' },
  { group: 'Business', label: 'Statements', href: '/statements', perm: 'statements.view' },
  { group: 'Business', label: 'Exceptions', href: '/exceptions', perm: 'exceptions.view' },
  { group: 'Settlement', label: 'Settlements', href: '/settlements', perm: 'settlements.view' },
  { group: 'Settlement', label: 'Reports', href: '/reports', perm: 'settlements.view' },
  { group: 'Settlement', label: 'Business rules', href: '/rules', perm: 'rules.view' },
  { group: 'Settlement', label: 'Compliance', href: '/compliance', perm: 'compliance.view' },
  { group: 'Administration', label: 'Team', href: '/team', perm: 'users.view' },
  { group: 'Administration', label: 'Roles & permissions', href: '/roles', perm: 'roles.view' },
  { group: 'Administration', label: 'AI models', href: '/ai', perm: 'ai.view' },
  { group: 'Administration', label: 'Audit log', href: '/audit', perm: 'audit.view' },
]
export const EVENT_TYPES: { type: string; label: string }[] = [
  { type: 'settlement.pending_verification', label: 'Settlement needs my verification' },
  { type: 'settlement.verified', label: 'Settlement ready for approval' },
  { type: 'settlement.approved', label: 'Settlement awaiting payment authorisation' },
  { type: 'settlement.on_hold', label: 'Settlement placed on hold' },
  { type: 'settlement.returned', label: 'Settlement returned for correction' },
  { type: 'settlement.paid', label: 'Settlement paid' },
  { type: 'exception.opened', label: 'New matching exception' },
  { type: 'ai.free_quota_exhausted', label: 'Free AI quota exhausted, switched to paid' },
  { type: 'system', label: 'System messages' },
]
