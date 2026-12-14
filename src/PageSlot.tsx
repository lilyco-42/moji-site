import {useEffect, useRef, useState, type ReactNode} from "react";

// Empty lazy images have no intrinsic height. Without a placeholder an entire
// chapter can appear to be in the viewport before the first response arrives.
const pending = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | undefined;
export function PageSlot({priority,children}:{priority:boolean;children:ReactNode}) {
  const ref = useRef<HTMLDivElement>(null);
  const [ready,setReady] = useState(priority || typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const node=ref.current;
    if (ready || priority || !node) return;
    observer ??= new IntersectionObserver(entries=>{
      for(const entry of entries) if(entry.isIntersecting) {
        pending.get(entry.target)?.();
        observer?.unobserve(entry.target);
      }
    },{rootMargin:"650px 0px"});
    pending.set(node,()=>setReady(true));
    observer.observe(node);
    return ()=>{pending.delete(node);observer?.unobserve(node)};
  },[ready, priority]);
  return ready || priority ? children : <div ref={ref} aria-hidden style={{aspectRatio:"5 / 7"}}/>;
}
