'use client';

import { previewProductStockFn } from '@/fn/product-stock-preview';
import { useQuery } from '@tanstack/react-query';
import { unwrap } from './types';
import { productStockPreviewKeys } from './product-stock-preview-query-keys';

export function useProductStockPreview(input: Parameters<typeof previewProductStockFn>[0] | null) {
  return useQuery({ queryKey: productStockPreviewKeys.preview(input), enabled: input !== null, staleTime: 0, retry: false,
    queryFn: async () => {
      if (!input) throw new Error('Complete product measurements to preview stock.');
      return unwrap(await previewProductStockFn(input));
    },
  });
}
