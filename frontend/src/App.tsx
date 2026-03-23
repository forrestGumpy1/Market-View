import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import TradingDashboard from "./TradingDashboard";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 0, refetchOnWindowFocus: false } },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TradingDashboard />
    </QueryClientProvider>
  );
}

