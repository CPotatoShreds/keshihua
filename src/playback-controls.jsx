import React from 'react';
import {Pause,Play,Radio} from 'lucide-react';

const speeds=[48,96,192,384];

export function PlaybackControls({player,onToggle,iconSize=14,strokeWidth=2}){
 const playing=player.mode==='live';
 const Icon=player.isReplay?(playing?Pause:Play):Radio;
 const label=player.isReplay?(playing?'暂停':'播放'):(playing?player.edgeLabel:'回到'+player.edgeLabel);
 return <>
  {player.isReplay&&<select className="replay-speed" aria-label="回放倍速" title="回放倍速"
   value={player.speed} onChange={event=>player.setSpeed(Number(event.target.value))}>
   {speeds.map(speed=><option key={speed} value={speed}>{speed}×</option>)}
  </select>}
  <button type="button" className={'live-button '+(playing?'active':'')} onClick={onToggle}>
   <Icon size={iconSize} strokeWidth={strokeWidth}/>{label}
  </button>
 </>;
}
