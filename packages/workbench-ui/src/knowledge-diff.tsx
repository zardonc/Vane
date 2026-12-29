import {useEffect,useRef} from 'react';
import {MergeView} from '@codemirror/merge';
import {EditorState} from '@codemirror/state';
import {EditorView} from '@codemirror/view';

/** The same read-only renderer is used by every knowledge approval. */
export function KnowledgeDiff({before,after}:{before:string|null;after:string}){
  const parent=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!parent.current)return;
    const extensions=[EditorState.readOnly.of(true),EditorView.editable.of(false),EditorView.lineWrapping];
    const view=new MergeView({parent:parent.current,a:{doc:before??'',extensions},b:{doc:after,extensions},highlightChanges:true,gutter:true});
    return()=>view.destroy();
  },[before,after]);
  return <div className="vane-diff" role="region" aria-label="Knowledge approval Diff"><div>Original{before===null?' (new file)':''} · Proposed</div><div ref={parent}/></div>;
}
