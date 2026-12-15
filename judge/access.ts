// Never interpret missing rehearsal secrets as authorization to open access.
export function accessMode(env:NodeJS.ProcessEnv){
  const mode=env.GT_ACCESS_MODE??'restricted';
  if(mode==='restricted')return 'restricted';
  if(mode==='public'&&!env.GT_INVITATION&&!env.GT_REHEARSAL_UNTIL&&!env.GT_GUEST_HASH)return 'public';
  return 'invalid';
}
