import {
  DynamicWidget,
  useDynamicContext
} from '@dynamic-labs/sdk-react-core';

export function AuthButton() {
  const { user, handleLogOut } = useDynamicContext();

  if (!user) {
    return <DynamicWidget />;
  }

  return (
    <button
      type="button"
      className="account-button"
      onClick={() => void handleLogOut()}
    >
      Log out
    </button>
  );
}
