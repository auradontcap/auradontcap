import { useState } from 'react';
import { Hologram2D, type HoloState } from './Hologram';
import { HologramGL } from './HologramGL';


export function Hologram({ state }: { state: HoloState }) {
  const [gl, setGl] = useState(true);
  return gl ? <HologramGL state={state} onFail={() => setGl(false)} /> : <Hologram2D state={state} />;
}
