import React from 'react';
import { Navbar } from '../components/Navbar.tsx';
import { Footer } from '../components/Footer.tsx';
import { SaleCalculator } from '../components/SaleCalculator.tsx';

interface SaleCalculatorPageProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onPopToRoot?: (root?: string) => void;
}

export function SaleCalculatorPage({ onNavigate, onPopToRoot }: SaleCalculatorPageProps) {
  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/calculator" />

      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:py-12">
        <div className="w-full max-w-lg">
          <SaleCalculator variant="page" />
        </div>
      </main>

      <Footer onNavigate={onNavigate} />
    </div>
  );
}
