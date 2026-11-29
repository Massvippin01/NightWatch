"use client";

import React from "react";
import { motion } from "framer-motion";
import { SKY_EASE } from "@/components/ui/sky";

/* Re-mounted by Next on every navigation: a short fade + rise, no exit choreography. */
export default function Template({ children }: { children: React.ReactNode }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.24, ease: SKY_EASE }}>
      {children}
    </motion.div>
  );
}
