import Link from "next/link";
import Image from "next/image";
import { Button } from "@/components/ui/button";


const HIGHLIGHTS = ["Clear soil insights", "Made for everyday growing"];

export default function Home() {
  return (
    <div className="flex flex-1 flex-col bg-[#FAF9F2]">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-6 px-6 py-5">
        <Link href="/" className="flex items-center gap-2.5">
          <span className="flex size-9 items-center justify-center rounded-full bg-[#1F4A2C] text-[#E4EDD8]">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="size-4.5"
              aria-hidden="true"
            >
              <path d="M19.5 4.5c0 8.3-5.2 13.5-13.5 13.5H4.5C4.5 9.7 9.7 4.5 18 4.5h1.5Z" />
              <path d="M4.5 20.5c2.5-4 5.5-6.5 9.5-8.5" />
            </svg>
          </span>
          <span className="text-lg font-semibold tracking-tight text-[#1F4A2C]">soilmeter</span>
        </Link>


       <Link href="/dashboard">
       <Button className="px-5 py-5 text-base font-medium text-white bg-[#1F4A2C] rounded-full cursor-pointer">
          Go to dashboard
        </Button>
       </Link>

      
      </header>

      <main className="mx-auto grid w-full max-w-6xl flex-1 items-center gap-14 px-6 pb-20 pt-4 lg:grid-cols-2 lg:gap-10">
        <section>
          <span className="inline-flex items-center gap-2 rounded-full border border-[#E1E6D8] bg-white px-4 py-1.5 text-[11px] font-medium uppercase tracking-[0.18em] text-[#3D4A3F]">
            <span className="size-1.5 rounded-full bg-[#1F4A2C]" />
            Better growing starts below
          </span>

          <h1 className="mt-8 text-5xl font-bold leading-[1.04] tracking-tight text-[#1F4A2C] sm:text-6xl lg:text-[4.25rem]">
            Get to know your soil.
          </h1>

          <p className="mt-8 max-w-xl text-lg leading-relaxed text-[#5B6B5E]">
            A little more insight goes a long way. Soilmeter helps you keep an eye on soil
            conditions and make thoughtful decisions for your plants.
          </p>

          <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-4">
            <Link
              href="/dashboard"
              className="group inline-flex items-center gap-3 rounded-full bg-[#1F4A2C] px-7 py-3.5 text-base font-medium text-white transition-colors hover:bg-[#173A22]"
            >
             Go to dashboard
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="size-4 transition-transform group-hover:translate-x-0.5"
                aria-hidden="true"
              >
                <path d="M5 12h14M13 6l6 6-6 6" />
              </svg>
            </Link>
            <span className="text-base text-[#5B6B5E]">Simple readings. Smarter care.</span>
          </div>

          <div className="mt-12 border-t border-[#E6E6DE] pt-6">
            <ul className="flex flex-wrap gap-x-10 gap-y-3 text-base text-[#3D4A3F]">
              {HIGHLIGHTS.map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="size-4 text-[#2F6B41]"
                    aria-hidden="true"
                  >
                    <path d="M5 12.5 10 17.5 19 7" />
                  </svg>
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="relative mx-auto w-full max-w-[540px]">
          <div className="relative isolate aspect-square w-full overflow-hidden rounded-full bg-[#E4EDD8]">
            <Image
              src="/soil_sensor.webp"
              alt="Soil moisture sensor probe"
              fill
              priority
              sizes="(max-width: 1024px) 85vw, 540px"
              className="object-contain mix-blend-multiply"
            />
          </div>

          <div className="absolute -right-2 top-14 rounded-2xl bg-white px-5 py-3.5 shadow-[0_10px_30px_-12px_rgba(31,74,44,0.35)]">
            <p className="text-xs text-[#7B8A7E]">Designed for</p>
            <p className="mt-0.5 text-sm font-semibold text-[#1F4A2C]">Everyday growing</p>
          </div>

          <div className="absolute -left-2 bottom-14 rounded-2xl bg-white px-5 py-3.5 shadow-[0_10px_30px_-12px_rgba(31,74,44,0.35)]">
            <p className="text-xs text-[#7B8A7E]">A closer look</p>
            <p className="mt-0.5 text-sm font-semibold text-[#1F4A2C]">Under the surface</p>
          </div>
        </section>
      </main>
    </div>
  );
}
