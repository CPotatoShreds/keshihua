const DEFAULTS={
 departMs:160,
 cloudMax:28,cloudMinFont:11,cloudMaxFont:32,cloudGap:6,
 textWindow:60,discussionWindow:6,discussionPage:20,
 chartMs:1050,chartEase:'cubic',focusEnd:.28,domainStart:.14,domainSpan:.56,fadeStart:.48,fadeSpan:.34,focusStroke:1.4,
 stageL:1.15,stageR:.85,stageGap:20,chartH:220,chartMH:245,chartSH:280,
 topicPadX:20,topicPadXM:12,topicPadB:10,headerH:55,headerHM:52,eventW:330,
 headerFadeDelay:300,headerFadeDur:400,
 treeRowGap:24,treeCompactRow:20,treeColMax:84,treeCompactCol:52,treeFont:12,treeCompactFont:11,treeChars:0,
 iconStroke:2,iconSearch:16,iconClear:13,iconChevron:12,iconBack:18,iconInfo:17,iconRadio:13,iconModalClose:18
};
const KEY='guanchao-view-preferences';

export function loadViewSettings(){
 let saved;
 try{saved=JSON.parse(localStorage.getItem(KEY));}catch{}
 return {
  ...DEFAULTS,
  discussionSort:saved?.discussionSort==='time'?'time':'hot',
  historyRevisionMode:saved?.historyRevisionMode==='original'?'original':'latest'
 };
}

export function saveViewSettings({discussionSort,historyRevisionMode}){
 try{localStorage.setItem(KEY,JSON.stringify({discussionSort,historyRevisionMode}));}catch{}
}
