import React, { useEffect, useRef } from 'react';
import JsBarcode from 'jsbarcode';

interface BarcodeSvgProps {
  value: string;
  height?: number;
  displayValue?: boolean;
  className?: string;
}

export const BarcodeSvg: React.FC<BarcodeSvgProps> = ({
  value,
  height = 38,
  displayValue = true,
  className = '',
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!svgRef.current || !value) return;
    try {
      JsBarcode(svgRef.current, value, {
        format: /^\d{13}$/.test(value) ? 'EAN13' : 'CODE128',
        width: 1.5,
        height,
        displayValue,
        fontSize: 11,
        margin: 4,
        background: '#ffffff',
        lineColor: '#071F49',
      });
    } catch {
      try {
        JsBarcode(svgRef.current, value, {
          format: 'CODE128',
          width: 1.5,
          height,
          displayValue,
          fontSize: 11,
          margin: 4,
        });
      } catch {
        // ignore invalid barcode string while typing
      }
    }
  }, [value, height, displayValue]);

  return <svg ref={svgRef} className={className} />;
};
