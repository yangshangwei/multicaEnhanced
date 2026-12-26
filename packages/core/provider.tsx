"use client";

import { useState } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { createQueryClient } from "./query-client";
import type { ReactNode } from "react";

export function QueryProvider({
  children,
  onQueryClientCreated,
}: {
  children: ReactNode;
  onQueryClientCreated?: (queryClient: QueryClient) => void;
}) {
  const [queryClient] = useState(() => {
    const qc = createQueryClient();
    onQueryClientCreated?.(qc);
    return qc;
  });
  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  );
}
