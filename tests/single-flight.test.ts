import { singleFlight } from "../src/utils/singleFlight";

describe("singleFlight", () => {
  it("shares one pending refresh operation for the same key", async () => {
    let resolve!: (value: string) => void;
    const operation = jest.fn(() => new Promise<string>((done) => { resolve = done; }));

    const first = singleFlight("GOOGLE:user-1", operation);
    const second = singleFlight("GOOGLE:user-1", operation);

    expect(second).toBe(first);
    expect(operation).toHaveBeenCalledTimes(0);
    await Promise.resolve();
    expect(operation).toHaveBeenCalledTimes(1);

    resolve("refreshed");
    await expect(Promise.all([first, second])).resolves.toEqual(["refreshed", "refreshed"]);
  });

  it("keeps different users and providers isolated", async () => {
    const operation = jest.fn(async () => "ok");

    await Promise.all([
      singleFlight("GOOGLE:user-1", operation),
      singleFlight("SPOTIFY:user-1", operation),
      singleFlight("GOOGLE:user-2", operation),
    ]);

    expect(operation).toHaveBeenCalledTimes(3);
  });

  it("clears a completed operation so later refreshes can run", async () => {
    const operation = jest.fn(async () => "ok");

    await singleFlight("DISCORD:user-1", operation);
    await singleFlight("DISCORD:user-1", operation);

    expect(operation).toHaveBeenCalledTimes(2);
  });
});
