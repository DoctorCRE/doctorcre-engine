export const APP_REPOSITORY = 'DoctorCRE/doctorcre-app';
const APP_REPOSITORY_ALIASES = Object.freeze([APP_REPOSITORY, 'jbookout/doctorcre-app']);
export const isAppRepository = value => APP_REPOSITORY_ALIASES.includes(value);
