import React from 'react';

const blue='#577d95',green='#749b89',clay='#bf896c';
const marks={
 cloud:<g fill={blue} fontFamily="Georgia,serif" fontWeight="bold"><text x="1" y="32" fontSize="36">A</text><text x="25" y="20" fontSize="24" fill={clay}>a</text><circle cx="33" cy="29" r="4" fill={green}/></g>,
 opinion:<><circle cx="14" cy="20" r="13" fill={blue}/><circle cx="32" cy="12" r="7" fill={clay}/><circle cx="30" cy="29" r="9" fill={green}/></>,
 emotion:<><circle cx="20" cy="20" r="17" fill={clay}/><path d="M13 15v2m14-2v2M12 24q8 11 16 0" stroke="white" strokeWidth="2.6" strokeLinecap="round" fill="none"/></>
};
export const names={cloud:'词云',opinion:'观点',emotion:'情绪'};
export function Mark({id}){
 return <svg viewBox="0 0 40 40" aria-hidden="true">{marks[id]}</svg>;
}
