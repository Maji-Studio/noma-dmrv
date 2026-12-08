import type { ProductStockPreviewInput } from '@/data-access/product-stock-preview';
import { outputStockKeys } from './output-stock-query-keys';

export const productStockPreviewKeys = {
  all: [...outputStockKeys.all, 'productPreview'] as const,
  preview: (input: ProductStockPreviewInput | null) => [...productStockPreviewKeys.all, input] as const,
};
