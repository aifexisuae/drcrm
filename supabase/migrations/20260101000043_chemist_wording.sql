-- Wording only: the permission catalogue (shown on the Roles screen) says "chemist" instead of "pharmacy", to match the rest of the app.
-- Permission keys such as 'pharmacies.view' are NOT changed: roles, policies and code refer to them. Safe to run more than once.
-- Run migrations 1 to 42 first.

update public.permissions
   set module      = replace(replace(replace(replace(module,      'Pharmacies', 'Chemists'), 'pharmacies', 'chemists'), 'Pharmacy', 'Chemist'), 'pharmacy', 'chemist'),
       label       = replace(replace(replace(replace(label,       'Pharmacies', 'Chemists'), 'pharmacies', 'chemists'), 'Pharmacy', 'Chemist'), 'pharmacy', 'chemist'),
       description = replace(replace(replace(replace(description, 'Pharmacies', 'Chemists'), 'pharmacies', 'chemists'), 'Pharmacy', 'Chemist'), 'pharmacy', 'chemist')
 where module ~* 'pharmac' or label ~* 'pharmac' or description ~* 'pharmac';
