export async function read(url: string): Promise<unknown> {
  return (await fetch(url)).json();
}
