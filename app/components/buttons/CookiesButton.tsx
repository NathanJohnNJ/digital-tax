"use client";
import { Cookie } from 'lucide-react';
import Typed from 'typed.js';
import { motion, hover } from 'motion/react';
import { useRef, useEffect, useState } from 'react';

export default function CookiesButton() {
  const ref = useRef(null);
  const el = useRef(null);
  const [typedElemenet, setTypedElement] = useState<any>();

  useEffect(()=>{
      return hover(ref.current, () => {
        const typed = new Typed(el.current, {
          strings: ['Cookies'],
          typeSpeed: 50,
          backSpeed: 50,
          loop: true,
          loopCount: 1,
          onStringTyped: () => {typed.stop(); document.querySelector(".typed-cursor")!.classList.add("hidden")},
        })
        setTypedElement(typed);
        typed.start()
  
        return () => {typed.start()};
      })
  }, [])

  function handleClick(){
    typedElemenet.destroy();
  }
  return (
    <div className="glow rounded-full">
      <motion.button
        aria-label="Cookie preferences"
        ref={ref}
        className="group text-center px-4 py-2.5 border-2 font-medium text-[14px] shadow-2xs hover:shadow-2xl border-slate-700/70 hover:scale-105 inner fixed bottom-4 right-4 z-50 flex items-center justify-center w-min h-fit bg-linear-60 from-slate-500/90 to-slate-400/90 to-80% hover:to-60% hover:to-slate-50/5 transition-all duration-75 rounded-full cursor-pointer"
        onClick={handleClick} onMouseLeave={handleClick}
      >
        <Cookie /><span ref={el} className="flex transition-all duration-300 origin-left"></span>
      </motion.button>
    </div>
  );
}