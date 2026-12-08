import { Outlet } from 'react-router-dom';
import { FundoDeLuz } from './FundoDeLuz';

// Telas sem lateral (onboarding, convite): o mesmo fundo de luz e a margem da página
// (docs/04-DESIGN.md §1.1 e §4), sem a navegação.
export default function PaginaSolta() {
  return (
    <>
      <FundoDeLuz />
      <div className="flex min-h-[100dvh] flex-col gap-4 p-pagina">
        <Outlet />
      </div>
    </>
  );
}
