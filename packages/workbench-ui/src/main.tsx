import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { Workbench } from './workbench.js';
import { createWorkbenchClient } from './client.js';
function App() {
  const [token,setToken]=useState(''),[client,setClient]=useState<ReturnType<typeof createWorkbenchClient>>();
  if(client)return <Workbench client={client}/>;
  return <main className="vane-panel"><h1>Connect to Vane</h1><form onSubmit={e=>{e.preventDefault();setClient(createWorkbenchClient(location.origin,token));setToken('');}}>
    <label>Local management credential<input type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)} required/></label><button>Connect</button></form></main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
